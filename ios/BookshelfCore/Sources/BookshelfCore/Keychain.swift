import Foundation
import Security

/// Where the session token lives.
///
/// The web app keeps its token in `localStorage`. The iOS equivalent would be
/// `UserDefaults`, which is a plist inside the app container — included in
/// device backups, readable from a restored backup, and trivially dumped from a
/// jailbroken device. A year-long bearer token that reads and writes someone's
/// whole library belongs in the Keychain instead.
public struct TokenStore: Sendable {
    public var read: @Sendable () -> String?
    public var write: @Sendable (String) -> Void
    public var delete: @Sendable () -> Void

    public init(
        read: @escaping @Sendable () -> String?,
        write: @escaping @Sendable (String) -> Void,
        delete: @escaping @Sendable () -> Void
    ) {
        self.read = read
        self.write = write
        self.delete = delete
    }

    public init(service: String = "com.enkela.bookshelf.sync", account: String = "session-token") {
        let keychain = Keychain(service: service, account: account)
        self.read = { keychain.read() }
        self.write = { keychain.write($0) }
        self.delete = { keychain.delete() }
    }

    /// Store a renewed token, but only if the session that asked for it is still
    /// the current one. A sign-out or a new sign-in that landed while the request
    /// was in flight must not be overwritten by the old session's replacement.
    public func renew(from sent: String, to fresh: String) {
        if read() == sent { write(fresh) }
    }

    /// For tests and previews. Never touches the Keychain, so a test run leaves
    /// nothing behind in the developer's login keychain.
    public static func inMemory() -> TokenStore {
        let box = Box()
        return TokenStore(
            read: { box.value },
            write: { box.value = $0 },
            delete: { box.value = nil }
        )
    }

    private final class Box: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: String?
        var value: String? {
            get { lock.lock(); defer { lock.unlock() }; return stored }
            set { lock.lock(); defer { lock.unlock() }; stored = newValue }
        }
    }
}

private struct Keychain: Sendable {
    let service: String
    let account: String

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    func read() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let token = String(data: data, encoding: .utf8),
              !token.isEmpty
        else { return nil }
        return token
    }

    func write(_ token: String) {
        // Replace in place. Deleting and re-adding left a moment with no token at
        // all, and the other SyncClient (community and sync each have one, on
        // their own actors) could read in that moment, send a request without a
        // token and sign the phone out on the 401. Renewal comes round daily, so
        // that moment did too.
        let data = Data(token.utf8)
        let status = SecItemUpdate(baseQuery as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        guard status == errSecItemNotFound else { return }
        var query = baseQuery
        query[kSecValueData as String] = data
        // AfterFirstUnlock, not WhenUnlocked: a background refresh has to be able
        // to sync while the phone is in a pocket. ThisDeviceOnly so the token is
        // left out of encrypted backups — restoring someone's backup onto a new
        // phone should not hand it a live session; signing in again is cheap.
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(query as CFDictionary, nil)
    }

    func delete() {
        SecItemDelete(baseQuery as CFDictionary)
    }
}

/// The signed-in account, as the server describes it. Never holds a password.
public struct AuthUser: Codable, Sendable, Hashable {
    public var id: String
    public var email: String
    public var fullName: String

    public init(id: String, email: String, fullName: String) {
        self.id = id
        self.email = email
        self.fullName = fullName
    }

    public var firstName: String {
        fullName.split(separator: " ").first.map(String.init) ?? fullName
    }

    /// Whether `other` is this same account signing back in. The id decides when
    /// both sides have one; an account saved before ids were kept falls back to
    /// the email, which the server treats case-insensitively too.
    public func isSameAccount(as other: AuthUser) -> Bool {
        if !id.isEmpty, !other.id.isEmpty { return id == other.id }
        return !email.isEmpty && email.lowercased() == other.email.lowercased()
    }
}

/// What the client can tell about a session token without the server's secret.
public enum SessionToken {
    /// True once the token's `exp` has passed. The payload is readable by anyone;
    /// only the server can *trust* it, but the client can still notice expiry
    /// without a round trip — which matters offline, where no 401 ever arrives
    /// to say so and the shelf keeps collecting changes that won't sync.
    /// An unreadable token is left for the server to judge.
    public static func isExpired(_ token: String, now: Date = Date()) -> Bool {
        guard let part = token.split(separator: ".").first else { return false }
        var b64 = part.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        b64 += String(repeating: "=", count: (4 - b64.count % 4) % 4)
        guard let data = Data(base64Encoded: b64),
              let payload = try? JSONValue.parse(data),
              let exp = payload["exp"].numberValue
        else { return false }
        return exp < now.timeIntervalSince1970
    }
}
