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

    /// A shelf kept aside just before something replaced it: this device's
    /// when the account's copy came in, or the account's when this device's was
    /// uploaded over it. The shelf itself is on disk; this is what the UI needs
    /// to offer it back.
    public struct ReplacedCopy: Codable, Sendable, Equatable {
        public var at: String
        public var books: Int
        /// "sync", "sign-in", "restore", "account" (the account's copy, replaced
        /// by this device's), "other-device" or "unsynced".
        public var reason: String
        /// Whose shelf it is. Copies from before this existed have none and count
        /// as the signed-in account's, which is what they always were.
        public var owner: AuthUser?
    }

    /// What a sign-in does with the shelf already on this device. Ported from
    /// `signInAction()` in `src/app.ts`; see there for the incident it exists
    /// for. The rule: another account's books never go into this one.
    public enum SignInAction: Equatable, Sendable { case adopt, seed, switchShelf, none, ask }

    public static func signInAction(isRegister: Bool, localBooks: Int, serverHasShelf: Bool, serverBooks: Int, otherOwner: Bool) -> SignInAction {
        if localBooks == 0 { return serverHasShelf ? .adopt : .none }
        if otherOwner { return .switchShelf }
        if isRegister || !serverHasShelf || serverBooks == 0 { return .seed }
        return .ask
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
    /// The kept copy, whoever it belongs to.
    private var storedReplaced: ReplacedCopy?
    /// Non-nil while an earlier copy can be restored — only ever the signed-in
    /// account's own, never a copy kept for someone else.
    public var replacedCopy: ReplacedCopy? {
        guard let copy = storedReplaced else { return nil }
        if let owner = copy.owner, let account, !owner.isSameAccount(as: account) { return nil }
        return copy
    }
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
    /// Another account's unsynced shelf, set aside when someone else signed in
    /// on this device. Offered back only to that account.
    private let asideStorage: ShelfStorage

    private var pushTask: Task<Void, Never>?
    private var lastPullAt: Date?
    /// The push on the wire. Pushes run one at a time: two in flight would carry
    /// the same base, and the second would 409 against this device's own first
    /// write — a "changed on another device" question about nothing.
    private var pushInFlight: Task<Bool, Error>?
    /// True from a fresh sign-in until it has settled which shelf this device
    /// holds (including while the sign-in question is open). Until then there is
    /// no sync base, so an automatic pull or push would meet the account's shelf
    /// as a 409 and ask a second, wrong question on top of the sign-in one.
    private var reconciling = false
    /// What the device was before the sign-in in progress, for "wrong account".
    private var preSignIn: PrevSession?

    /// Every change syncs right away; the short delay only folds a burst into
    /// one write. Workers KV's free tier is ~1k writes/day, so heavy reader use
    /// (one write a minute while reading) is what to watch on the dashboard.
    private let pushDelay: TimeInterval = 0.4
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
        replacedStorage: ShelfStorage = .applicationSupport(filename: "replaced-shelf.json"),
        asideStorage: ShelfStorage = .applicationSupport(filename: "aside-shelf.json")
    ) {
        self.asideStorage = asideStorage
        self.store = store
        self.client = client
        self.tokens = tokens
        self.defaults = defaults
        self.normalizer = normalizer
        self.replacedStorage = replacedStorage
        self.signedOutAccount = defaults.data(forKey: Keys.signedOut).flatMap { try? JSONDecoder().decode(AuthUser.self, from: $0) }
        self.storedReplaced = defaults.data(forKey: Keys.replaced).flatMap { try? JSONDecoder().decode(ReplacedCopy.self, from: $0) }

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

    /// What this device was before a sign-in: whose shelf it holds, the version
    /// it last agreed on with that account, and whether it has changes that
    /// account never received. Captured before the new session clears any of it.
    struct PrevSession { var owner: AuthUser?; var base: String?; var dirty: Bool }

    private func adoptSession(_ response: SyncClient.AuthResponse, mode: SignInMode) async throws {
        let prev = PrevSession(owner: signedOutAccount, base: syncBase, dirty: isDirty)
        // The same account coming back after its session expired keeps its sync
        // base, so an ordinary pull merges it — only a real two-sided
        // divergence asks. Anyone else starts from no base at all.
        let resumed = mode == .signIn
            && syncBase != nil
            && signedOutAccount?.isSameAccount(as: response.user) == true
        pushTask?.cancel()
        reconciling = !resumed
        preSignIn = resumed ? nil : prev
        if !resumed { syncBase = nil }
        setSignedOut(nil)
        tokens.write(response.token)
        account = response.user
        defaults.set(try? JSONEncoder().encode(response.user), forKey: Keys.account)
        status = .idle
        if resumed { await pull(); offerAside() } else { await reconcileAfterSignIn(mode: mode, prev: prev) }
    }

    /// Ported from `afterSignIn()`. See `signInAction` for the rule.
    private func reconcileAfterSignIn(mode: SignInMode, prev: PrevSession) async {
        do {
            let remote = try await client.fetchShelf()
            guard let account else { finishReconciling(); return }
            let owner = prev.owner
            // The marker for a session that lapsed before markers existed has no
            // email and no id: whose books those are is unknown, so that asks.
            let otherOwner = owner.map { !($0.id.isEmpty && $0.email.isEmpty) && !$0.isSameAccount(as: account) } ?? false
            let serverBooks = remote.blob.map { normalizer.normalize($0).books.count } ?? 0
            switch Self.signInAction(isRegister: mode == .register, localBooks: store.state.books.count,
                                     serverHasShelf: remote.blob != nil, serverBooks: serverBooks, otherOwner: otherOwner) {
            case .adopt:
                if let blob = remote.blob { adopt(blob: blob, updatedAt: remote.updatedAt) }
                finishReconciling()
            case .none:
                finishReconciling()
            case .seed:
                finishReconciling()
                try await push(force: true)
            case .switchShelf:
                if let owner { switchShelf(from: owner, dirty: prev.dirty, remote: remote) }
                finishReconciling()
            case .ask:
                // Stays reconciling until resolve(useServer:) or abandonSignIn().
                pendingConflict = Conflict(
                    origin: .signIn,
                    serverState: normalizer.normalize(remote.blob ?? .null),
                    serverUpdatedAt: remote.updatedAt,
                    localBookCount: store.state.books.count
                )
                return
            }
            offerAside()
        } catch {
            finishReconciling()
            // Offline at sign-in is fine — the next change or foreground pulls.
            apply(error)
        }
    }

    private func finishReconciling() {
        reconciling = false
        preSignIn = nil
    }

    /// This device held another account's shelf. It leaves; this account's
    /// arrives. Changes the other account never received are set aside for when
    /// it signs in here again, and offered only to it.
    private func switchShelf(from owner: AuthUser, dirty: Bool, remote: SyncClient.RemoteShelf) {
        let books = store.state.books.count
        if dirty {
            do {
                try asideStorage.write(try store.state.encodedJSON())
                let copy = ReplacedCopy(at: ISO8601.string(from: Date()), books: books, reason: "other-account", owner: owner)
                defaults.set(try? JSONEncoder().encode(copy), forKey: Keys.aside)
            } catch {
                print("bookshelf: couldn't set the other account's shelf aside — \(error)")
            }
        }
        // A kept copy from before copies had owners is the previous account's too.
        if var copy = storedReplaced, copy.owner == nil {
            copy.owner = owner
            storedReplaced = copy
            defaults.set(try? JSONEncoder().encode(copy), forKey: Keys.replaced)
        }
        if let blob = remote.blob {
            var next = normalizer.normalize(blob)
            if let updatedAt = remote.updatedAt { next.updatedAt = updatedAt }
            store.adopt(next)
            syncBase = remote.updatedAt
        } else {
            store.replace(with: normalizer.defaultState())
            syncBase = nil
        }
        let who = owner.email.isEmpty ? "the previous account" : owner.email
        record(origin: "sign-in", choice: "switched account; left \(who)'s \(books) books out of it", books: books)
    }

    /// This account's unsynced shelf has been waiting here since someone else
    /// signed in on this device: hand it back as the kept copy, with an undo.
    private func offerAside() {
        guard let account,
              let raw = defaults.data(forKey: Keys.aside),
              let aside = try? JSONDecoder().decode(ReplacedCopy.self, from: raw),
              let owner = aside.owner, owner.isSameAccount(as: account),
              let data = try? asideStorage.read(), !data.isEmpty
        else { return }
        do {
            try replacedStorage.write(data)
            var copy = aside
            copy.reason = "unsynced"
            storedReplaced = copy
            defaults.set(try? JSONEncoder().encode(copy), forKey: Keys.replaced)
            undoOffer = copy
            defaults.removeObject(forKey: Keys.aside)
            try? asideStorage.write(Data())
        } catch {
            print("bookshelf: couldn't hand back the set-aside shelf — \(error)")
        }
    }

    /// "Wrong account? Sign out" on the sign-in question: end the session and
    /// put the device back exactly as it was, signed out with its own shelf and
    /// sync base. Nothing on either side has changed yet.
    public func abandonSignIn() async {
        let prev = preSignIn
        pendingConflict = nil
        pushTask?.cancel()
        try? await client.logout()
        tokens.delete()
        account = nil
        defaults.removeObject(forKey: Keys.account)
        setSignedOut(prev?.owner)
        syncBase = prev?.base
        finishReconciling()
        status = signedOutAccount == nil ? .signedOut : .needsLogin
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
        // A copy of this person's shelf leaves with them. One kept for another
        // account stays: it's waiting for THAT person to sign in here again.
        if replacedCopy != nil { discardReplaced() }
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

    /// Called after every change: sends it to the account right away. The
    /// short delay only folds a burst of edits into one write.
    public func schedulePush() {
        guard isSignedIn else { return }
        pushTask?.cancel()
        pushTask = Task { [weak self, pushDelay] in
            try? await Task.sleep(for: .seconds(pushDelay))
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

    /// Queued behind any push already on the wire (see `pushInFlight`).
    @discardableResult
    public func push(force: Bool) async throws -> Bool {
        while let running = pushInFlight { _ = await running.result }
        guard isSignedIn else { return false }
        // Mid sign-in only the sign-in's own (forced) writes go out.
        if reconciling && !force { return false }
        // Queued behind a push that already carried this change: nothing to send.
        if !force && !isDirty { return true }
        let task = Task { try await pushNow(force: force) }
        pushInFlight = task
        defer { pushInFlight = nil }
        return try await task.value
    }

    private func pushNow(force: Bool) async throws -> Bool {
        status = .syncing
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
        guard isSignedIn, !reconciling else { return }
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
            finishReconciling()
            adopt(state: conflict.serverState, updatedAt: conflict.serverUpdatedAt,
                  reason: conflict.origin == .signIn ? "sign-in" : "sync")
            markSynced()
        } else {
            // The account's copy is about to be overwritten: keep it here first,
            // so this choice is an undo away rather than final.
            keepReplaced(conflict.serverState, reason: conflict.origin == .signIn ? "account" : "other-device")
            undoOffer = storedReplaced
            finishReconciling()
            // Force, because the whole point is to overwrite what the server has.
            try? await push(force: true)
        }
        if conflict.origin == .signIn { offerAside() }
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
        // Replacing work the account never received, or a copy that would take
        // away books this device has: keep this device's first, so the wrong
        // side of a conflict — or someone else's upload over the account — is an
        // undo rather than a loss. Only unsynced work gets the immediate Undo; a
        // big drop is kept quietly and offered in Settings.
        let dirty = isDirty
        if !store.state.books.isEmpty,
           dirty || Self.droppedBooks(store.state, next) >= 3,
           !Self.sameContent(store.state, next) {
            keepReplaced(store.state, reason: reason)
            if dirty { undoOffer = storedReplaced }
        }
        store.adopt(next)
        syncBase = updatedAt
    }

    /// How many of this device's books taking `incoming` would remove.
    public static func droppedBooks(_ local: WireState, _ incoming: WireState) -> Int {
        let ids = Set(incoming.books.map(\.id))
        return local.books.filter { !ids.contains($0.id) }.count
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
            let copy = ReplacedCopy(at: ISO8601.string(from: Date()), books: state.books.count, reason: reason, owner: account)
            storedReplaced = copy
            defaults.set(try? JSONEncoder().encode(copy), forKey: Keys.replaced)
        } catch {
            print("bookshelf: couldn't keep the replaced shelf — \(error)")
        }
    }

    /// Put the kept copy back. What it replaces is kept in turn, so an undo can
    /// itself be undone; the restored shelf is a new local change and syncs up.
    public func restoreReplaced() async {
        guard replacedCopy != nil, // the signed-in account's own, never someone else's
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
        storedReplaced = nil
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
        static let aside = "enkelas-sync-aside"
    }
}
