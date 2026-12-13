import Foundation
import Security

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

    func current() throws -> String? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            throw URLError(.userAuthenticationRequired)
        }
        let session = try JSONDecoder().decode(Session.self, from: data)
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

    private func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw URLError(.cannotRemoveFile)
        }
    }
}
