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
        var chats: Block?
        var room: Block?
    }

    private var snapshot: Snapshot?
    private var session: Credentials?
    private let file: URL?
    private let now: @Sendable () -> Date
    private let ttl: TimeInterval = 12 * 3600
    private var decodedRoom: (Data,ChatHistory)?


    init(file: URL? = nil, now: @escaping @Sendable () -> Date = { Date() }) {
        self.file = file
        self.now = now
    }

    func open(_ item: Credentials) {
        if session == item { return }
        session = item
        decodedRoom = nil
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
        if let old = snapshot, identity.messagingEnabled == true, identity.scope == old.identity.scope,
           let chats = old.chats, valid(chats.date) {
            fresh.chats = chats
            if let room = old.room, valid(room.date) { fresh.room = room }
        }
        if fresh.room == nil { purgeMedia() }
        if snapshot?.identity.scope != identity.scope { purgePhotos() }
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
        let oldest = (snapshot.blocks.values.map(\.date) + [snapshot.room?.date,snapshot.chats?.date].compactMap { $0 }).min() ?? snapshot.date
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

    private func allowed(_ scope:Scope) -> Bool {
        guard let workspace = identity()?.value else { return false }
        return workspace.scope == scope && workspace.messagingEnabled == true
    }

    func chats(_ scope:Scope) -> ChatList? {
        guard allowed(scope), let block = snapshot?.chats, valid(block.date) else { return nil }
        return try? JSONDecoder().decode(ChatList.self,from:block.bytes)
    }

    func history(_ id:String,scope:Scope) -> ChatHistory? {
        guard chats(scope)?.target(id:id,hint:nil) != nil,
              let block = snapshot?.room, valid(block.date) else { decodedRoom = nil; return nil }
        if let (bytes,stored) = decodedRoom, bytes == block.bytes, stored.page?.id == id { return stored }
        guard let stored = try? JSONDecoder().decode(ChatHistory.self,from:block.bytes),
              stored.page?.id == id else { return nil }
        decodedRoom = (block.bytes,stored)
        return stored
    }

    func forgetChats(_ scope:Scope) {
        guard snapshot?.identity.scope == scope else { return }
        snapshot?.chats = nil
        snapshot?.room = nil
        purgeMedia()
        persist()
    }

    func saveChats(_ list:ChatList,scope:Scope) {
        guard allowed(scope) else { return }
        guard let current = list.target(id:nil,hint:nil) else { forgetChats(scope); return }
        if chats(scope)?.target(id:nil,hint:nil)?.id != current.id {
            snapshot?.room = nil
            purgeMedia()
        }
        var active = list
        active.items = [current]
        if let bytes = try? JSONEncoder().encode(active) {
            snapshot?.chats = Block(bytes:bytes,date:now())
            persist()
        }
    }

    func saveRoom(_ value:ChatHistory,scope:Scope) {
        guard let recent = value.recent(), let id = recent.page?.id,
              chats(scope)?.target(id:id,hint:nil) != nil else { return }
        if let old = history(id,scope:scope)?.page, let next = recent.page,
           (Int64(old.revision) ?? 0) > (Int64(next.revision) ?? 0) { return }
        guard let bytes = try? JSONEncoder().encode(recent) else { return }
        if snapshot?.room?.bytes == bytes { return }
        decodedRoom = (bytes,recent)
        snapshot?.room = Block(bytes:bytes,date:now())
        persist()
    }

    private func mediaURL(_ id:String,_ item:ChatFile,thumb:Bool,scope:Scope) -> URL? {
        guard let file, let uuid = UUID(uuidString:item.id),
              history(id,scope:scope)?.rows.contains(where:{ !$0.hidden && !$0.deleted && $0.files.contains(item) }) == true else { return nil }
        return file.appendingPathExtension("chat-media").appendingPathComponent(uuid.uuidString + (thumb ? ".thumb" : ".media"))
    }

    private func purgeMedia() {
        decodedRoom = nil
        guard let folder = file?.appendingPathExtension("chat-media") else { return }
        for url in (try? FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil)) ?? [] {
            if UUID(uuidString:url.deletingPathExtension().lastPathComponent) != nil { try? FileManager.default.removeItem(at:url) }
        }
    }

    func media(_ id:String,_ item:ChatFile,thumb:Bool,scope:Scope) -> Data? {
        #if os(iOS)
        guard let session, let url = mediaURL(id,item,thumb:thumb,scope:scope),
              let encoded = try? Data(contentsOf:url), let box = try? AES.GCM.SealedBox(combined:encoded),
              let bytes = try? AES.GCM.open(box,using:key(session),authenticating:Data(url.lastPathComponent.utf8)),
              thumb || bytes.count == item.size else { return nil }
        return bytes
        #else
        return nil
        #endif
    }

    func saveMedia(_ bytes:Data,_ id:String,_ item:ChatFile,thumb:Bool,scope:Scope) {
        #if os(iOS)
        guard let session, bytes.count <= 24_000_000, ["photo","video"].contains(item.kind),
              let url = mediaURL(id,item,thumb:thumb,scope:scope) else { return }
        storeBytes(bytes,at:url,session:session)
        #endif
    }

    private func purgePhotos() {
        guard let folder=file?.appendingPathExtension("photos") else { return }
        try? FileManager.default.removeItem(at:folder)
    }

    #if os(iOS)
    private func photoURL(_ path:String, scope:Scope) -> URL? {
        guard identity()?.value.scope == scope, let file,
              let name=MediaFile.photoCacheName(path,scope:scope) else { return nil }
        return file.appendingPathExtension("photos").appendingPathComponent(name)
    }

    func photo(_ path:String,scope:Scope) -> MediaFile? {
        guard let session, let url = photoURL(path,scope:scope),
              let date = try? url.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate, valid(date),
              let data = try? Data(contentsOf:url), let box = try? AES.GCM.SealedBox(combined:data),
              let bytes = try? AES.GCM.open(box,using:key(session),authenticating:Data(url.lastPathComponent.utf8)),
              let split = bytes.firstIndex(of:0), split < 64,
              let type = String(data:bytes.prefix(split),encoding:.utf8), MediaFile.images.contains(type) else { return nil }
        return MediaFile(bytes:Data(bytes.dropFirst(split+1)),type:type)
    }

    func savePhoto(_ image:MediaFile,path:String,scope:Scope) {
        guard let session, MediaFile.images.contains(image.type), let url = photoURL(path,scope:scope) else { return }
        storeBytes(Data(image.type.utf8) + Data([0]) + image.bytes,at:url,session:session)
    }

    private func storeBytes(_ bytes:Data,at url:URL,session:Credentials) {
        do {
            var folder = url.deletingLastPathComponent()
            let manager = FileManager.default
            try manager.createDirectory(at:folder,withIntermediateDirectories:true)
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try folder.setResourceValues(flags)
            let files = try manager.contentsOfDirectory(at:folder,includingPropertiesForKeys:[.contentModificationDateKey,.fileSizeKey])
            let entries = files.compactMap { path -> (URL,Date,Int)? in
                guard let info = try? path.resourceValues(forKeys:[.contentModificationDateKey,.fileSizeKey]) else { return nil }
                return (path,info.contentModificationDate ?? .distantPast,info.fileSize ?? 0)
            }.sorted { $0.1 < $1.1 }
            var total = entries.reduce(bytes.count) { $0 + $1.2 }
            for entry in entries where total > 512_000_000 {
                try manager.removeItem(at:entry.0)
                total -= entry.2
            }
            let sealed = try AES.GCM.seal(bytes,using:key(session),authenticating:Data(url.lastPathComponent.utf8))
            try sealed.combined?.write(to:url,options:[.atomic,.completeFileProtection])
        } catch { return }
    }
    #endif

    func suspend() {
        #if os(iOS)
        decodedRoom = nil
        if file != nil { session = nil; snapshot = nil }
        #endif
    }

    func consent(_ value: Bool) { snapshot?.allowWidgets = value; persist() }
    func widgetsAllowed() -> Bool { snapshot?.allowWidgets == true && identity() != nil }

    func invalidate() { snapshot?.blocks.removeAll(); persist() }

    func clear() {
        purgeMedia()
        purgePhotos()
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
