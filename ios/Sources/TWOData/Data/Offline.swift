import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

// Small, read-only snapshot. Persistence is Apple-only. Linux tests use the same
// scoping, expiry and invalidation logic with the file sink disabled.
actor OfflineCache {
    private struct Block: Codable { let bytes: Data; let date: Date }
    private struct Snapshot: Codable {
        let identity: Workspace
        let date: Date
        var history: NavigationHistory?
        var allowWidgets: Bool?
        var blocks = [String: Block]()
    }

    private var snapshot: Snapshot?
    private var session: Credentials?
    private let file: URL?
    private let now: @Sendable () -> Date
    private let ttl: TimeInterval = 12 * 3600

    init(file: URL? = nil, now: @escaping @Sendable () -> Date = { Date() }) {
        self.file = file
        self.now = now
    }

    func open(_ item: Credentials) {
        if session == item { return }
        session = item
        snapshot = nil
        #if canImport(CryptoKit)
        if let file, let bytes = try? Data(contentsOf: file), let box = try? AES.GCM.SealedBox(combined: bytes),
           let data = try? AES.GCM.open(box, using: key(item)) {
            snapshot = try? JSONDecoder().decode(Snapshot.self, from: data)
        }
        #endif
    }

    func identify(_ identity: Workspace) {
        guard session != nil else { return }
        var fresh = Snapshot(identity: identity, date: now())
        if let previous = snapshot, previous.identity.scope == identity.scope {
            fresh.allowWidgets = previous.allowWidgets
            if valid(previous.date) { fresh.history = previous.history }
            fresh.blocks = previous.blocks.filter { valid($0.value.date) }
        }
        snapshot = fresh
        persist()
    }

    private func valid(_ date: Date) -> Bool {
        guard let session, session.expires > now() else { return false }
        let age = now().timeIntervalSince(date)
        return age >= 0 && age < ttl
    }

    func remaining() -> TimeInterval {
        guard let session, let snapshot, valid(snapshot.date) else { return 0 }
        let oldest = snapshot.blocks.values.map(\.date).min() ?? snapshot.date
        let deadline = min(session.expires,min(snapshot.date,oldest).addingTimeInterval(ttl))
        return max(0,deadline.timeIntervalSince(now()))
    }

    func identity() -> ReadResult<Workspace>? {
        guard let snapshot, valid(snapshot.date) else { return nil }
        return ReadResult(value: snapshot.identity, saved: snapshot.date)
    }

    func save<T: Encodable>(_ value: T, key: String, scope: Scope) {
        guard identity()?.value.scope == scope, let data = try? JSONEncoder().encode(value),
              data.count <= 2_000_000 else { return }
        if let blocks = snapshot?.blocks, blocks.count >= 4, blocks[key] == nil,
           let oldest = blocks.min(by: { $0.value.date < $1.value.date })?.key {
            snapshot?.blocks[oldest] = nil
        }
        snapshot?.blocks[key] = Block(bytes: data, date: now())
        persist()
    }

    func load<T: Decodable>(key: String, scope: Scope) -> ReadResult<T>? {
        guard identity()?.value.scope == scope, let block = snapshot?.blocks[key], valid(block.date),
              let data = try? JSONDecoder().decode(T.self, from: block.bytes) else { return nil }
        return ReadResult(value: data, saved: block.date)
    }

    func remember(_ history: NavigationHistory, scope: Scope) {
        guard identity()?.value.scope == scope else { return }
        snapshot?.history = history
        persist()
    }

    func history(scope: Scope) -> NavigationHistory? {
        guard identity()?.value.scope == scope else { return nil }
        return snapshot?.history
    }

    func suspend() {
        #if os(iOS)
        if file != nil { session = nil; snapshot = nil }
        #endif
    }

    func consent(_ value: Bool) { snapshot?.allowWidgets = value; persist() }
    func widgetsAllowed() -> Bool { snapshot?.allowWidgets == true && identity() != nil }

    func invalidate() { snapshot?.blocks.removeAll(); persist() }

    func clear() {
        snapshot = nil
        session = nil
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    #if canImport(CryptoKit)
    private func key(_ session: Credentials) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(session.value.utf8)), salt: Data(),
                               info: Data("ru.only-two.app.read-cache.v1".utf8), outputByteCount: 32)
    }
    #endif

    private func persist() {
        #if os(iOS)
        guard let session, var file, let snapshot else { return }
        do {
            let data = try JSONEncoder().encode(snapshot)
            let sealed = try AES.GCM.seal(data, using: key(session))
            guard let formatted = sealed.combined else { return }
            try formatted.write(to: file, options: [.atomic, .completeFileProtection])
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try file.setResourceValues(flags)
        } catch { try? FileManager.default.removeItem(at: file) }
        #endif
    }
}
