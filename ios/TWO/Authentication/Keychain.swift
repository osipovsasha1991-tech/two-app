import Foundation
import Security
import LocalAuthentication

// The ordinary item is replaced by a single-byte marker after the ACL-protected
// copy is installed. There is no password or fallback session in UserDefaults.
actor Keychain: SessionVault {
    let host: String
    init(host: String) { self.host = host }

    private let marker = Data([0])
    private var unlocked: Credentials?
    private var generation = UUID()

    private func query(_ biometric: Bool) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: biometric ? "ru.only-two.native.biometric" : "ru.only-two.native.session",
         kSecAttrAccount as String: host]
    }

    private func fetch(_ biometric: Bool = false, context: LAContext? = nil) throws -> Data? {
        var request = query(biometric)
        request[kSecReturnData as String] = true
        if let context { request[kSecUseAuthenticationContext as String] = context }
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let bytes = result as? Data else { throw Failure.locked }
        return bytes
    }

    private func remove(_ biometric: Bool) throws {
        let status = SecItemDelete(query(biometric) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.locked }
    }

    private func put(_ bytes: Data, biometric: Bool = false) throws {
        var attributes = query(biometric)
        attributes[kSecValueData as String] = bytes
        if biometric {
            guard let acl = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                            .biometryCurrentSet, nil) else { throw Failure.locked }
            attributes[kSecAttrAccessControl as String] = acl
        } else {
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        }
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if !biometric && status == errSecDuplicateItem {
            guard SecItemUpdate(query(false) as CFDictionary,
                                [kSecValueData as String: bytes] as CFDictionary) == errSecSuccess else { throw Failure.locked }
        } else if status != errSecSuccess { throw Failure.locked }
    }

    func protected() throws -> Bool { try fetch() == marker }

    func read() throws -> Credentials? {
        guard let data = try fetch() else { return nil }
        if data == marker {
            guard let unlocked else { throw Failure.locked }
            return unlocked
        }
        return try JSONDecoder().decode(Credentials.self, from: data)
    }

    func write(_ value: Credentials) throws {
        try clear()
        try put(JSONEncoder().encode(value))
    }

    func clear() throws {
        lock()
        try remove(true)
        try remove(false)
    }

    func lock() { unlocked = nil; generation = UUID() }

    private func authenticate() async throws -> LAContext {
        let revision = generation
        let context = LAContext()
        context.localizedFallbackTitle = ""
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
              [.faceID, .touchID].contains(context.biometryType) else {
            throw Failure.input("Настройте Face ID или Touch ID в настройках iPhone.")
        }
        guard try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
                                                localizedReason: "Подтвердите доступ к TWO"),
              generation == revision else { throw Failure.locked }
        return context
    }

    func unlock() async throws {
        guard try protected() else { return }
        let context = try await authenticate()
        guard let bytes = try fetch(true, context: context) else { throw Failure.locked }
        unlocked = try JSONDecoder().decode(Credentials.self, from: bytes)
    }

    func protect(_ enabled: Bool) async throws {
        guard try protected() != enabled, let session = try read(), session.expires > Date() else { throw Failure.locked }
        let context = try await authenticate()
        if enabled {
            try remove(true)
            try put(JSONEncoder().encode(session), biometric: true)
            do { try put(marker) } catch { try? remove(true); throw error }
            unlocked = session
        } else {
            guard let bytes = try fetch(true, context: context) else { throw Failure.locked }
            try put(bytes)
            unlocked = nil
            try remove(true)
        }
        generation = UUID()
    }
}
