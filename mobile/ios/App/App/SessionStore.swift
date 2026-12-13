import Foundation
import Security
import LocalAuthentication
import WidgetKit

// Owned only by the native transport. No "get token" bridge method or WebView cookie.
actor SessionStore {
    private struct Session: Codable {
        let value: String
        let expires: Date
    }

    private var query: [String: Any] {
        #if DEBUG
        let account = "stage.only-two.ru"
        #else
        let account = "only-two.ru"
        #endif
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ru.only-two.app.session",
            kSecAttrAccount as String: account
        ]
    }

    static let shared = SessionStore()
    private var unlocked: Session?
    private var generation = UUID()
    private var widgetRevision = UUID()

    // The primary entry contains either a regular session or a one-byte marker.
    // The second entry can only be read with the enrolled biometric set.
    private var protectedQuery: [String: Any] {
        var item = query
        item[kSecAttrService as String] = "ru.only-two.app.biometric"
        return item
    }

    private func read(_ itemQuery: [String: Any], context: LAContext? = nil) throws -> Data? {
        var lookup = itemQuery
        if let context { lookup[kSecUseAuthenticationContext as String] = context }
        lookup[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            throw URLError(.userAuthenticationRequired)
        }
        return data
    }

    private let marker = Data([0])
    func protected() throws -> Bool { try read(query) == marker }

    func lock() {
        unlocked = nil
        generation = UUID()
    }

    private func authenticate() async throws -> LAContext {
        let version = generation
        let context = LAContext()
        context.localizedFallbackTitle = ""
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
              context.biometryType == .faceID,
              try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
                                                localizedReason: "Подтвердите доступ к TWO"),
              generation == version else { throw URLError(.userAuthenticationRequired) }
        return context
    }

    func unlock() async throws {
        guard try protected() else { return }
        let context = try await authenticate()
        guard let data = try read(protectedQuery, context: context) else {
            throw URLError(.userAuthenticationRequired)
        }
        unlocked = try JSONDecoder().decode(Session.self, from: data)
        _ = try current()
    }

    func setProtection(_ enabled: Bool) async throws {
        guard try protected() != enabled, try current() != nil else {
            throw URLError(.userAuthenticationRequired)
        }
        let context = try await authenticate()
        if enabled {
            guard let data = try read(query), !data.isEmpty,
                  let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                                .biometryCurrentSet, nil) else {
                throw URLError(.cannotWriteToFile)
            }
            let session = try JSONDecoder().decode(Session.self, from: data)
            try remove(protectedQuery)
            var item = protectedQuery
            item[kSecAttrAccessControl as String] = access
            item[kSecValueData as String] = data
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw URLError(.cannotWriteToFile) }
            do { try write(marker) } catch { try? remove(protectedQuery); throw error }
            unlocked = session
        } else {
            guard let data = try read(protectedQuery, context: context) else {
                throw URLError(.userAuthenticationRequired)
            }
            try write(data)
            unlocked = nil
            try remove(protectedQuery)
        }
        generation = UUID()
    }

    func current() throws -> String? {
        guard let data = try read(query) else { return nil }
        let session: Session
        if data == marker {
            guard let unlocked else { throw URLError(.userAuthenticationRequired) }
            session = unlocked
        } else {
            session = try JSONDecoder().decode(Session.self, from: data)
        }
        guard session.expires > Date() else {
            try clear()
            return nil
        }
        return session.value
    }

    // Only successful authentication can rotate the session. A late 401
    // for a previous account must never clear the current one.
    func update(_ response: HTTPURLResponse, previous: String?) throws {
        guard let url = response.url else { throw URLError(.badServerResponse) }
        if (url.path == "/api/auth/logout" && response.statusCode == 200)
            || (url.path == "/api/auth/me" && response.statusCode == 401) {
            if try current() == previous { try clear() }
            return
        }
        guard ["/api/auth/login", "/api/auth/verify-email"].contains(url.path),
              (200..<300).contains(response.statusCode) else { return }
        guard let header = response.value(forHTTPHeaderField: "Set-Cookie"),
              let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url)
                .first(where: { $0.name == "two_session" }),
              cookie.domain == url.host, cookie.path == "/", cookie.isHTTPOnly, cookie.isSecure,
              cookie.value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let expires = cookie.expiresDate, expires > Date() else {
            throw URLError(.cannotParseResponse)
        }
        let data = try JSONEncoder().encode(Session(value: cookie.value, expires: expires))
        guard try current() == previous else { throw URLError(.cancelled) }
        try clear()
        try write(data)
    }

    private func write(_ data: Data) throws {
        var record = query
        record[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        record[kSecValueData as String] = data
        let status = SecItemAdd(record as CFDictionary, nil)
        if status == errSecDuplicateItem {
            let change = [kSecValueData as String: data]
            guard SecItemUpdate(query as CFDictionary, change as CFDictionary) == errSecSuccess else {
                throw URLError(.cannotWriteToFile)
            }
        } else if status != errSecSuccess {
            throw URLError(.cannotWriteToFile)
        }
    }

    func widgetAccess() throws -> (Bool, String) {
        guard try current() != nil else { throw URLError(.userAuthenticationRequired) }
        return (WidgetSnapshot.enabled, widgetRevision.uuidString)
    }

    func publish(_ snapshot: WidgetSnapshot, revision: String) throws {
        guard try current() != nil, revision == widgetRevision.uuidString else { throw URLError(.cancelled) }
        try snapshot.save()
        WidgetCenter.shared.reloadAllTimelines()
    }

    func clearWidgets() {
        widgetRevision = UUID()
        WidgetSnapshot.remove()
        WidgetCenter.shared.reloadAllTimelines()
    }

    func clear() throws {
        lock()
        clearWidgets()
        try remove(protectedQuery)
        try remove(query)
    }

    private func remove(_ item: [String: Any]) throws {
        let status = SecItemDelete(item as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw URLError(.cannotRemoveFile)
        }
    }
}
