import Foundation
import Observation

/// Sync policy, ported from `pushData` / `pullData` / `adoptServer` in `src/app.ts`.
///
/// The rule worth stating plainly, because it is the whole design:
///
/// - A **pull** resolves itself. Whichever side has the newer `updatedAt` wins,
///   because one of them is simply behind.
/// - A **409 on push** does *not*. It means both devices edited from the same
///   base, so neither copy contains the other's changes and picking silently
///   throws someone's reading away. The user chooses, and the choice is recorded
///   in the conflict log so "where did that session go?" has an answer.
///
/// Everything is offline-first. The shelf on disk is the source of truth; the
/// server is a copy that catches up. A failed sync is never allowed to lose a
/// local change.
@Observable
@MainActor
public final class SyncEngine {

    public enum Status: Equatable, Sendable {
        case signedOut
        case idle
        case syncing
        case offline
        case needsLogin
        case error(String)
    }

    /// A divergence waiting on the user. Held rather than resolved so the UI can
    /// show what each side contains before anything is overwritten.
    public struct Conflict: Identifiable, Sendable {
        public let id = UUID()
        public enum Origin: String, Sendable { case push = "sync push", signIn = "sign-in" }
        public let origin: Origin
        public let serverState: WireState
        public let serverUpdatedAt: String?
        public let localBookCount: Int
        public var serverBookCount: Int { serverState.books.count }
    }

    /// This device's shelf, kept aside just before a sync replaced it while it
    /// still held changes the account had never received. The shelf itself is
    /// on disk; this is what the UI needs to offer it back.
    public struct ReplacedCopy: Codable, Sendable, Equatable {
        public var at: String
        public var books: Int
        /// "sync", "sign-in" or "restore" — the last when an undo put it aside.
        public var reason: String
    }

    public struct ConflictEntry: Codable, Identifiable, Sendable {
        public var id = UUID()
        public var at: String
        public var origin: String
        public var choice: String
        public var books: Int
    }

    // MARK: - Observable state

    public private(set) var status: Status = .signedOut
    public private(set) var account: AuthUser?
    public private(set) var lastSyncedAt: Date?
    public private(set) var conflictLog: [ConflictEntry] = []
    /// Who was signed in when the session lapsed. Non-nil means this device WAS
    /// syncing and has silently stopped — the case the persistent banner is for.
    /// Also what lets the next sign-in tell "the same person coming back" (merge
    /// normally) from "someone else" (ask).
    public private(set) var signedOutAccount: AuthUser?
    /// Counts changes made while `signedOutAccount` is waiting for a sign-in.
    /// The app watches it to ask for one right after the change is saved, so
    /// reading logged while signed out reaches the account instead of piling up
    /// on this phone. A device that never signed in doesn't count: nobody asks.
    public private(set) var signedOutChanges = 0
    /// Non-nil while an earlier copy of this device's shelf can be restored.
    public private(set) var replacedCopy: ReplacedCopy?
    /// Set the moment a sync replaces unsynced local work, so the UI can offer
    /// an immediate Undo. The UI clears it when the offer times out.
    public var undoOffer: ReplacedCopy?
    /// Non-nil while a divergence is waiting on the user. The UI presents it and
    /// calls `resolve(useServer:)`.
    public var pendingConflict: Conflict?

    public var isSignedIn: Bool { account != nil }

    /// "Çelik's Bookshelf" for whoever is signed in, falling back to the app's
    /// own name when nobody is. Ported from `renderTitle()` in `src/app.ts` so a
    /// household sharing the app sees the same thing on the phone as in the
    /// browser.
    ///
    /// This is the title *inside* the app. iOS gives an app no way to rename its
    /// own home-screen icon at runtime — `CFBundleDisplayName` is fixed at build
    /// time — so the icon stays "Bookshelf" whoever is signed in.
    public var displayTitle: String {
        let first = (account?.fullName ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: " ")
            .first
            .map(String.init) ?? ""
        return first.isEmpty ? "Enkela's Bookshelf" : "\(first)'s Bookshelf"
    }

    // MARK: - Dependencies

    private let client: SyncClient
    private let store: BookshelfStore
    private let tokens: TokenStore
    private let defaults: UserDefaults
    private let normalizer: Normalizer
    private let replacedStorage: ShelfStorage

    private var pushTask: Task<Void, Never>?
    private var lastPushAt: Date?
    private var lastPullAt: Date?

    /// The free Workers KV tier allows roughly a thousand writes a day. Without
    /// coalescing, a reading session logged every minute would spend the whole
    /// budget before lunch and take everyone's sync down with it.
    private let pushInterval: TimeInterval = 120
    private let pullInterval: TimeInterval = 60

    public convenience init(store: BookshelfStore, defaults: UserDefaults = .standard) {
        let tokens = TokenStore()
        self.init(
            store: store,
            // The client reads the token straight from the store on each request,
            // so there is no window in which it is unset.
            client: SyncClient(
                baseURL: SyncClient.configuredBaseURL(defaults),
                tokenProvider: tokens.read,
                onTokenRenewed: { tokens.renew(from: $0, to: $1) }
            ),
            tokens: tokens,
            defaults: defaults
        )
    }

    public init(
        store: BookshelfStore,
        client: SyncClient = SyncClient(),
        tokens: TokenStore = TokenStore(),
        defaults: UserDefaults = .standard,
        normalizer: Normalizer = Normalizer(),
        replacedStorage: ShelfStorage = .applicationSupport(filename: "replaced-shelf.json")
    ) {
        self.store = store
        self.client = client
        self.tokens = tokens
        self.defaults = defaults
        self.normalizer = normalizer
        self.replacedStorage = replacedStorage
        self.signedOutAccount = defaults.data(forKey: Keys.signedOut).flatMap { try? JSONDecoder().decode(AuthUser.self, from: $0) }
        self.replacedCopy = defaults.data(forKey: Keys.replaced).flatMap { try? JSONDecoder().decode(ReplacedCopy.self, from: $0) }

        self.account = defaults.data(forKey: Keys.account).flatMap { try? JSONDecoder().decode(AuthUser.self, from: $0) }
        self.conflictLog = defaults.data(forKey: Keys.conflictLog).flatMap { try? JSONDecoder().decode([ConflictEntry].self, from: $0) } ?? []
        self.lastSyncedAt = defaults.object(forKey: Keys.lastSync) as? Date

        // The token is the credential; the account record is just a display name.
        // If the Keychain has no token we are signed out no matter what the
        // defaults say — that is the state after a restore onto a new device.
        if tokens.read() != nil, account != nil {
            status = .idle
        } else {
            account = nil
            status = signedOutAccount == nil ? .signedOut : .needsLogin
        }
        // Expired while the app was closed: say so now rather than on the first
        // 401, which never comes while the phone is offline.
        if let token = tokens.read(), account != nil, SessionToken.isExpired(token) {
            handleAuthExpired()
        }
        // A session that lapsed before `signedOutAccount` existed left nothing
        // behind: the old expiry cleared the account and the sync base without
        // recording who it was. The last-sync stamp survives that, so a device
        // that has synced before and still holds books, with no account and no
        // marker, is one of those. It gets the banner too, without an email.
        // Mirrors looksLikeLapsedSession() in the web app.
        if account == nil, signedOutAccount == nil, lastSyncedAt != nil, !store.state.books.isEmpty {
            setSignedOut(AuthUser(id: "", email: "", fullName: ""))
            status = .needsLogin
        }
    }

    // MARK: - Sign in / out

    public func signIn(email: String, password: String) async throws {
        let response = try await client.login(email: email, password: password)
        try await adoptSession(response, mode: .signIn)
    }

    public func register(email: String, fullName: String, password: String) async throws {
        let response = try await client.register(email: email, fullName: fullName, password: password)
        try await adoptSession(response, mode: .register)
    }

    private enum SignInMode { case signIn, register }

    private func adoptSession(_ response: SyncClient.AuthResponse, mode: SignInMode) async throws {
        // The same account coming back after its session lapsed keeps its sync
        // base, so an ordinary pull can tell exactly what changed on each side:
        // this device's offline work goes up without a question, and only a real
        // two-sided divergence asks. Anyone else starts from no base at all.
        let resumed = mode == .signIn
            && syncBase != nil
            && signedOutAccount?.isSameAccount(as: response.user) == true
        if !resumed { syncBase = nil }
        setSignedOut(nil)
        tokens.write(response.token)
        account = response.user
        defaults.set(try? JSONEncoder().encode(response.user), forKey: Keys.account)
        status = .idle
        if resumed { await pull() } else { await reconcileAfterSignIn(mode: mode) }
    }

    /// Ported from `afterSignIn()`. Four cases, and the fourth is the one that
    /// matters: a device with books signing into an account that also has books
    /// is a genuine conflict, not something to resolve by timestamp — neither
    /// copy is "behind", they are just different.
    private func reconcileAfterSignIn(mode: SignInMode) async {
        do {
            let remote = try await client.fetchShelf()
            let localHasBooks = !store.state.books.isEmpty

            switch (mode, remote.blob, localHasBooks) {
            case (.register, _, _):
                // A brand-new account has nothing to lose; this device's shelf
                // becomes the account's.
                try await push(force: true)
            case (_, .some(let blob), false):
                adopt(blob: blob, updatedAt: remote.updatedAt)
            case (_, .some(let blob), true):
                pendingConflict = Conflict(
                    origin: .signIn,
                    serverState: normalizer.normalize(blob),
                    serverUpdatedAt: remote.updatedAt,
                    localBookCount: store.state.books.count
                )
            case (_, .none, _):
                try await push(force: true)
            }
        } catch {
            // Offline at sign-in is fine — the next change or foreground pulls.
            apply(error)
        }
    }

    /// Signing out is a privacy boundary: this device must not keep the previous
    /// account's library sitting on it. Anything unsynced is pushed first, and if
    /// that push fails the caller is told, so "sign out" can never be the thing
    /// that loses a day's reading.
    @discardableResult
    public func signOut(clearLocalShelf: Bool = true) async -> Bool {
        var pushed = true
        if isSignedIn, isDirty {
            pushed = (try? await push(force: false)) ?? false
        }
        // Best effort: offline, the token is still dropped here, and it can only
        // be used by whoever already holds a copy of it.
        if isSignedIn { try? await client.logout() }
        tokens.delete()
        account = nil
        defaults.removeObject(forKey: Keys.account)
        defaults.removeObject(forKey: Keys.syncBase)
        setSignedOut(nil)
        // A copy of this person's shelf; it leaves with them.
        discardReplaced()
        // A deliberate sign-out isn't a lapsed session; without this, the next
        // launch with books on the shelf would take it for one.
        defaults.removeObject(forKey: Keys.lastSync)
        lastSyncedAt = nil
        status = .signedOut
        if clearLocalShelf {
            store.replace(with: normalizer.defaultState())
        }
        return pushed
    }

    /// The token stopped working — a password change elsewhere, or a deleted
    /// account. The local shelf is deliberately left alone: it is still the
    /// user's data, and wiping it because a session expired would be theft.
    /// Drop a session the server has rejected.
    ///
    /// Public because community requests hit 401 too, and until this runs the app
    /// still believes it is signed in — so it renders empty lists instead of a
    /// sign-in prompt, and the user is told they have no clubs when the truth is
    /// that their token is dead.
    public func sessionExpired() { handleAuthExpired() }

    /// The sync base is KEPT. It's what lets the same account signing back in
    /// merge this device's offline changes instead of asking which copy to throw
    /// away — clearing it here is what used to turn every expiry into a choice
    /// between two shelves.
    private func handleAuthExpired() {
        if let account { setSignedOut(account) }
        tokens.delete()
        account = nil
        defaults.removeObject(forKey: Keys.account)
        status = .needsLogin
    }

    /// Stop reminding: this device stays local. "Not now" on the banner only
    /// lasts until the app is next opened; this is the permanent answer.
    public func stayLocal() {
        setSignedOut(nil)
        defaults.removeObject(forKey: Keys.lastSync)
        lastSyncedAt = nil
        status = .signedOut
    }

    private func setSignedOut(_ user: AuthUser?) {
        signedOutAccount = user
        if let user { defaults.set(try? JSONEncoder().encode(user), forKey: Keys.signedOut) }
        else { defaults.removeObject(forKey: Keys.signedOut) }
    }

    public func changePassword(current: String, new: String) async throws {
        let response = try await client.changePassword(current: current, new: new)
        // The server revokes every other session and issues a fresh token; without
        // storing it this device would sign itself out on the next request.
        tokens.write(response.token)
        account = response.user
        defaults.set(try? JSONEncoder().encode(response.user), forKey: Keys.account)
    }

    public func requestPasswordReset(email: String) async throws {
        try await client.requestPasswordReset(email: email)
    }

    /// Delete the account on the server, then leave this device blank.
    public func deleteAccount(password: String) async throws {
        try await client.deleteAccount(password: password)
        tokens.delete()
        account = nil
        defaults.removeObject(forKey: Keys.account)
        defaults.removeObject(forKey: Keys.syncBase)
        defaults.removeObject(forKey: Keys.lastSync)
        setSignedOut(nil)
        discardReplaced()
        status = .signedOut
        store.replace(with: normalizer.defaultState())
    }

    // MARK: - Push / pull

    /// True when this device holds changes the server hasn't seen.
    public var isDirty: Bool {
        store.state.updatedAt > (syncBase ?? "")
    }

    /// Debounced push, called after every change. Coalesced so a burst of edits
    /// costs one cloud write rather than one per keystroke.
    public func schedulePush() {
        guard isSignedIn else {
            if signedOutAccount != nil { signedOutChanges += 1 }
            return
        }
        pushTask?.cancel()
        let elapsed = lastPushAt.map { Date().timeIntervalSince($0) } ?? .greatestFiniteMagnitude
        let delay = elapsed >= pushInterval ? 1.2 : (pushInterval - elapsed)
        pushTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            try? await self?.push(force: false)
        }
    }

    /// Flush anything pending. Call when the app backgrounds — a debounced push
    /// that hasn't fired yet dies with the process.
    public func flush() async {
        pushTask?.cancel()
        guard isSignedIn, isDirty else { return }
        try? await push(force: false)
    }

    @discardableResult
    public func push(force: Bool) async throws -> Bool {
        guard isSignedIn else { return false }
        status = .syncing
        lastPushAt = Date()
        do {
            let updatedAt = try await client.pushShelf(store.state, baseUpdatedAt: syncBase, force: force)
            syncBase = updatedAt
            markSynced()
            return true
        } catch SyncClient.Failure.unauthorized {
            expiredDuringSync()
            return false
        } catch SyncClient.Failure.conflict(let blob, let updatedAt) {
            // Both sides moved from the same base. Ask — do not guess.
            pendingConflict = Conflict(
                origin: .push,
                serverState: normalizer.normalize(blob),
                serverUpdatedAt: updatedAt,
                localBookCount: store.state.books.count
            )
            status = .idle
            return false
        } catch {
            apply(error)
            throw error
        }
    }

    public func pull() async {
        guard isSignedIn else { return }
        status = .syncing
        lastPullAt = Date()
        do {
            let remote = try await client.fetchShelf()
            guard let blob = remote.blob else {
                // Account exists but has no shelf yet — this device seeds it.
                if !store.state.books.isEmpty { try await push(force: true) } else { markSynced() }
                return
            }
            let serverUpdatedAt = remote.updatedAt ?? ""
            let localUpdatedAt = store.state.updatedAt

            // A newer server copy is only safe to take when this device has
            // nothing of its own outstanding. If it does, both sides have moved
            // and adopting would silently discard local reading — the same
            // divergence a 409 catches on the way out, caught here on the way in.
            //
            // The web app makes the same three-way check against its sync base
            // (see `pullData()`); both used to trust the newer timestamp alone.
            if serverUpdatedAt > localUpdatedAt, isDirty, syncBase != serverUpdatedAt {
                pendingConflict = Conflict(
                    origin: .push,
                    serverState: normalizer.normalize(blob),
                    serverUpdatedAt: remote.updatedAt,
                    localBookCount: store.state.books.count
                )
                status = .idle
            } else if serverUpdatedAt > localUpdatedAt {
                adopt(blob: blob, updatedAt: remote.updatedAt)
                markSynced()
            } else if localUpdatedAt > serverUpdatedAt {
                // We're ahead — push instead. Not a conflict: the server simply
                // hasn't caught up.
                try await push(force: false)
            } else {
                syncBase = serverUpdatedAt
                markSynced()
            }
        } catch SyncClient.Failure.unauthorized {
            expiredDuringSync()
        } catch {
            apply(error)
        }
    }

    /// A sync just found the session over. If it was carrying changes, those are
    /// the changes the sign-in prompt is for, so count them as made signed out:
    /// otherwise the session someone just logged would get only the banner.
    private func expiredDuringSync() {
        handleAuthExpired()
        if isDirty, signedOutAccount != nil { signedOutChanges += 1 }
    }

    /// Pull, but not more often than once a minute.
    public func pullIfStale() async {
        guard isSignedIn else { return }
        if let last = lastPullAt, Date().timeIntervalSince(last) < pullInterval { return }
        await pull()
    }

    // MARK: - Conflict resolution

    /// The user has chosen. `useServer` takes the other device's copy; otherwise
    /// this device's copy overwrites it.
    public func resolve(useServer: Bool) async {
        guard let conflict = pendingConflict else { return }
        pendingConflict = nil
        record(conflict, useServer: useServer)

        if useServer {
            adopt(state: conflict.serverState, updatedAt: conflict.serverUpdatedAt,
                  reason: conflict.origin == .signIn ? "sign-in" : "sync")
            markSynced()
        } else {
            // Force, because the whole point is to overwrite what the server has.
            try? await push(force: true)
        }
    }

    private func record(_ conflict: Conflict, useServer: Bool) {
        record(
            origin: conflict.origin.rawValue,
            choice: useServer ? "kept the other device's copy" : "kept this device's copy",
            books: useServer ? conflict.serverBookCount : conflict.localBookCount
        )
    }

    private func record(origin: String, choice: String, books: Int) {
        let entry = ConflictEntry(at: ISO8601.string(from: Date()), origin: origin, choice: choice, books: books)
        // Newest first, capped — a log nobody can read is not a log.
        conflictLog = Array(([entry] + conflictLog).prefix(20))
        defaults.set(try? JSONEncoder().encode(conflictLog), forKey: Keys.conflictLog)
    }

    // MARK: - Adoption

    private func adopt(blob: JSONValue, updatedAt: String?) {
        adopt(state: normalizer.normalize(blob), updatedAt: updatedAt)
    }

    private func adopt(state incoming: WireState, updatedAt: String?, reason: String = "sync") {
        var next = incoming
        // Keep the server's timestamp rather than stamping now: `updatedAt` is
        // the concurrency token, and inventing a newer one here would make this
        // device look ahead of the server it just copied.
        if let updatedAt { next.updatedAt = updatedAt }
        // Replacing work the account never received: keep it aside first, so
        // picking the wrong side of a conflict is an undo rather than a loss.
        if isDirty, !store.state.books.isEmpty, !Self.sameContent(store.state, next) {
            keepReplaced(store.state, reason: reason)
            undoOffer = replacedCopy
        }
        store.adopt(next)
        syncBase = updatedAt
    }

    private static func sameContent(_ a: WireState, _ b: WireState) -> Bool {
        var a = a, b = b
        a.updatedAt = ""; b.updatedAt = ""
        return a == b
    }

    // MARK: - The replaced copy

    private func keepReplaced(_ state: WireState, reason: String) {
        do {
            try replacedStorage.write(try state.encodedJSON())
            let copy = ReplacedCopy(at: ISO8601.string(from: Date()), books: state.books.count, reason: reason)
            replacedCopy = copy
            defaults.set(try? JSONEncoder().encode(copy), forKey: Keys.replaced)
        } catch {
            print("bookshelf: couldn't keep the replaced shelf — \(error)")
        }
    }

    /// Put the kept copy back. What it replaces is kept in turn, so an undo can
    /// itself be undone; the restored shelf is a new local change and syncs up.
    public func restoreReplaced() async {
        guard replacedCopy != nil,
              let data = try? replacedStorage.read(), !data.isEmpty,
              let value = try? JSONValue.parse(data)
        else { return }
        let restored = normalizer.normalize(value)
        let current = store.state
        undoOffer = nil
        if current.books.isEmpty { discardReplaced() } else { keepReplaced(current, reason: "restore") }
        store.replace(with: restored)
        record(origin: "restore", choice: "brought back this device's earlier copy", books: restored.books.count)
        if isSignedIn { _ = try? await push(force: false) }
    }

    public func discardReplaced() {
        replacedCopy = nil
        undoOffer = nil
        defaults.removeObject(forKey: Keys.replaced)
        try? replacedStorage.write(Data())
    }

    // MARK: - Status and storage

    private func apply(_ error: Error) {
        if case SyncClient.Failure.offline = error {
            status = .offline
        } else {
            status = .error(error.localizedDescription)
        }
    }

    private func markSynced() {
        lastSyncedAt = Date()
        defaults.set(lastSyncedAt, forKey: Keys.lastSync)
        status = .idle
    }

    /// The server's `updatedAt` as of the last successful exchange — the base for
    /// the next optimistic write.
    private var syncBase: String? {
        get { defaults.string(forKey: Keys.syncBase) }
        set {
            if let newValue { defaults.set(newValue, forKey: Keys.syncBase) }
            else { defaults.removeObject(forKey: Keys.syncBase) }
        }
    }

    private enum Keys {
        static let account = "enkelas-sync-account"
        static let syncBase = "enkelas-sync-base"
        static let lastSync = "enkelas-sync-last"
        static let conflictLog = "enkelas-sync-conflicts"
        static let signedOut = "enkelas-sync-signed-out"
        static let replaced = "enkelas-sync-replaced"
    }
}
