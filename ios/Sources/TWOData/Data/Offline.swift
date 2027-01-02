import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

// Read snapshots and the durable outbox have separate lifetimes. Linux tests use the same
// scoping, expiry and invalidation logic with the file sink disabled.
actor OfflineCache {
    private struct Block: Codable { let bytes: Data; let date: Date }
    private struct Snapshot: Codable {
        let identity: Workspace
        let date: Date
        var sync: SyncSpace?
        var history: NavigationHistory?
        var allowWidgets: Bool?
        var blocks = [String: Block]()
        var chats: Block?
        var room: Block?
    }

    private var snapshot: Snapshot?
    private var outbox = [PendingWrite]()
    private var volatileFiles = [String:Data]()
    private var unreadable = false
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
        outbox = []
        volatileFiles = [:]
        unreadable = false
        #if os(iOS)
        if let url = queueURL("pending"), FileManager.default.fileExists(atPath:url.path) {
            do {
                outbox = try JSONDecoder().decode([PendingWrite].self, from: readSealed("pending"))
            } catch { unreadable = true }
        }
        #endif
        decodedRoom = nil
        snapshot = nil
        #if canImport(CryptoKit)
        if let file, let bytes = try? Data(contentsOf: file), let box = try? AES.GCM.SealedBox(combined: bytes),
           let data = try? AES.GCM.open(box, using: key(item)) {
            snapshot = try? JSONDecoder().decode(Snapshot.self, from: data)
        }
        #endif
    }

    func identify(_ identity: Workspace, sync: SyncSpace? = nil) {
        guard session != nil else { return }
        var fresh = Snapshot(identity: identity, date: now())
        fresh.sync = sync
        if let previous = snapshot, previous.identity.scope == identity.scope, previous.sync == sync {
            fresh.allowWidgets = previous.allowWidgets
            if valid(previous.date) { fresh.history = previous.history }
            fresh.blocks = previous.blocks.filter { valid($0.value.date) }
        }
        if let old = snapshot, identity.messagingEnabled == true, identity.scope == old.identity.scope, old.sync == sync,
           let chats = old.chats, valid(chats.date) {
            fresh.chats = chats
            if let room = old.room, valid(room.date) { fresh.room = room }
        }
        if fresh.room == nil { purgeMedia() }
        if snapshot?.identity.scope != identity.scope || snapshot?.sync != sync { purgePhotos() }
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
        if let blocks = snapshot?.blocks, blocks.count >= 64, blocks[key] == nil,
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
              let type = String(data:bytes.prefix(split),encoding:.utf8), (MediaFile.images.contains(type) || (type == "application/pdf" && path.hasPrefix(PendingWrite.documents + "/"))) else { return nil }
        return MediaFile(bytes:Data(bytes.dropFirst(split+1)),type:type)
    }

    func savePhoto(_ image:MediaFile,path:String,scope:Scope) {
        guard let session, (MediaFile.images.contains(image.type) || (image.type == "application/pdf" && path.hasPrefix(PendingWrite.documents + "/"))), let url = photoURL(path,scope:scope) else { return }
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
        if file != nil { session = nil; snapshot = nil; outbox = [] }
        #endif
    }

    func consent(_ value: Bool) { snapshot?.allowWidgets = value; persist() }
    func widgetsAllowed() -> Bool { snapshot?.allowWidgets == true && identity() != nil }

    func forgetSocial(_ key:String, _ scope:Scope) {
        guard identity()?.value.scope == scope else { return }
        snapshot?.blocks[key] = nil
        persist()
    }

    func invalidate() {
        let pages = snapshot?.blocks.filter { $0.key.hasPrefix("/api/") } ?? [:]
        snapshot?.blocks = pages
        persist()
    }

    func clear(discardPending: Bool = true) {
        if discardPending { eraseQueue() }
        outbox = []
        volatileFiles = [:]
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

struct SyncSpace: Codable, Equatable {
    let scope, membership: String
    func matches(_ current: Scope) -> Bool {
        scope == current.user + ":" + (current.pair ?? "") &&
            membership.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil
    }
}

struct SyncPage: Codable {
    var payload: Fields
    var versions: [String:String]
}

struct PendingWrite: Codable, Identifiable {
    struct File: Codable {
        let slot, name, mime: String
        let size: Int
    }
    let space: SyncSpace
    let key: String
    var path: String
    let method: String
    var body: Fields
    var target: String
    var version: String?
    var files = [File]()
    var id: String { key }
    var resource: String { String(path.prefix { $0 != "?" }) }
    var query: [String:String] {
        var result = [String:String]()
        for item in URLComponents(string:path)?.queryItems ?? [] { result[item.name] = item.value }
        return result
    }
    static let documents = "/api/couples/trips/attachments"
    static let messages = "/api/messaging"
    var created: Bool { method == "POST" && target == key }
    var summary: String {
        if resource == Social.contacts { return "Друзья и контакты" }
        if resource == Social.circles { return body["type"] == "message" ? "Сообщение друзьям" : "В кругу друзей" }
        if resource == Self.messages { return "Сообщение" }
        if let title = body["title"]?.text, !title.isEmpty { return title }
        if let name = body["name"]?.text, !name.isEmpty { return name }
        switch resource {
        case Resource.shopping.path: return "Список покупок"
        case Resource.photos.path: return "Фотография"
        case Resource.albums.path: return "Альбом"
        case Self.documents: return "Документ бронирования"
        case Resource.trips.path, Resource.tripItems.path: return "Поездка"
        case Resource.finance.path: return "Финансы"
        case Resource.events.path: return "Календарь"
        default: return "Коллекция"
        }
    }

    static func route(_ path:String, _ query:[String:String]) -> String {
        if query.isEmpty { return path }
        var c = URLComponents()
        c.path = path
        c.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name:$0.key,value:$0.value) }
        return c.string?.replacingOccurrences(of:"+",with:"%2B") ?? path
    }

    mutating func replace(_ old:String, with new:String, version token:String?) {
        if target == old { target = new; version = token }
        guard old != new else { return }
        var params = query
        for field in ["id","tripId","taskId","bookingId","placeEntryId","calendarEventId","entryId","albumId","coverPhotoId","room","target","album","list"] {
            if params[field] == old { params[field] = new }
            if body[field] == .s(old) { body[field] = .s(new) }
        }
        if resource == Social.circles, let photos = body["photos"]?.items {
            body["photos"] = .list(photos.map { $0 == .s(old) ? .s(new) : $0 })
        }
        if var details = body["details"]?.fields, details["taskListId"] == .s(old) {
            details["taskListId"] = .s(new)
            body["details"] = .object(details)
        }
        path = Self.route(resource,params)
    }
}

extension OfflineCache {
    func binding(_ scope:Scope) -> SyncSpace? {
        guard identity()?.value.scope == scope, let space = snapshot?.sync, space.matches(scope) else { return nil }
        return space
    }

    private func queueURL(_ name:String) -> URL? {
        #if os(iOS)
        guard let file, let session else { return nil }
        let suffix = SHA256.hash(data:Data(session.value.utf8)).prefix(16).map { String(format:"%02x",$0) }.joined()
        return URL.applicationSupportDirectory.appendingPathComponent(file.lastPathComponent + ".outbox-" + suffix)
            .appendingPathComponent(name)
        #else
        return nil
        #endif
    }

    private func writeSealed(_ bytes:Data, _ name:String) throws {
        #if os(iOS)
        if let url = queueURL(name), let session {
            var folder = url.deletingLastPathComponent()
            try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try folder.setResourceValues(flags)
            let box = try AES.GCM.seal(bytes,using:key(session),authenticating:Data(name.utf8))
            guard let data = box.combined else { throw Failure.invalid }
            try data.write(to:url,options:[.atomic,.completeFileProtection])
            return
        }
        #endif
        guard file == nil else { throw Failure.locked }
        volatileFiles[name] = bytes
    }

    private func readSealed(_ name:String) throws -> Data {
        #if os(iOS)
        if let url = queueURL(name), let session {
            let box = try AES.GCM.SealedBox(combined:Data(contentsOf:url))
            return try AES.GCM.open(box,using:key(session),authenticating:Data(name.utf8))
        }
        #endif
        guard let value = volatileFiles[name] else { throw Failure.missing }
        return value
    }

    private func eraseQueue() {
        if let url = queueURL("pending") { try? FileManager.default.removeItem(at:url.deletingLastPathComponent()) }
    }

    private func removeFiles(_ items:[PendingWrite.File]) {
        for item in items {
            if let url = queueURL(item.slot) { try? FileManager.default.removeItem(at:url) }
            volatileFiles[item.slot] = nil
        }
    }

    private func commit(_ next:[PendingWrite]) throws {
        guard !unreadable else { throw Failure.locked }
        try writeSealed(JSONEncoder().encode(next),"pending")
        outbox = next
    }

    func pending(_ scope:Scope) throws -> [PendingWrite] {
        guard !unreadable else { throw Failure.input("Не удалось открыть очередь. Разблокируйте устройство и откройте TWO снова.") }
        guard let space = binding(scope) else { return [] }
        return outbox.filter { $0.space == space }
    }

    func enqueue(_ scope:Scope, path:String, method:Method, body:Fields, key:UUID,
                 uploads:[(String,MediaFile)] = []) throws -> PendingWrite {
        guard let space = binding(scope) else { throw Failure.offline }
        let id = key.uuidString.lowercased()
        if let item = outbox.first(where:{ $0.key == id && $0.space == space }) { return item }
        var item = PendingWrite(space:space,key:id,path:path,method:method.rawValue,body:body,target:id)
        let link = item.resource == Resource.tripItems.path && body["type"] == "task" && method == .post && body["mode"] != "create"
        if method != .post || link {
            let target = method == .delete ? item.query["id"] : body[link ? "taskId" : "id"]?.text
            guard let target, UUID(uuidString:target) != nil else { throw Failure.invalid }
            item.target = target
            if item.resource == Resource.shopping.path {
                guard let base:ReadResult<SyncPage> = load(key:item.resource,scope:scope) else { throw Failure.offline }
                var page = base.value
                for op in try pending(scope) { page.project(op,path:item.resource,query:[:]) }
                guard let before = page.payload["lists"]?.items.first(where:{ $0.fields["id"]?.text == target }),
                      let name = before.fields["name"] else { throw Failure.missing }
                item.body["previousName"] = name
            } else if !outbox.contains(where:{ $0.space == space && $0.target == target }) {
                for (route,block) in (snapshot?.blocks ?? [:]).sorted(by:{ $0.value.date > $1.value.date })
                    where route.hasPrefix("/api/") && valid(block.date) {
                    if let token = (try? JSONDecoder().decode(SyncPage.self,from:block.bytes))?.versions[target] {
                        item.version = token
                        break
                    }
                }
                guard item.version != nil else { throw Failure.input("Откройте запись при подключении к сети, чтобы проверить её версию.") }
            }
        }
        let size = outbox.flatMap(\.files).reduce(0) { $0 + $1.size }
        guard outbox.count < 1000, uploads.reduce(size,{ $0 + $1.1.bytes.count }) <= 512_000_000 else {
            throw Failure.input("Очередь заполнена. Подключитесь к сети для синхронизации.")
        }
        do {
            for (name,file) in uploads {
                let slot = UUID().uuidString
                try writeSealed(file.bytes,slot)
                item.files.append(.init(slot:slot,name:name,mime:file.type,size:file.bytes.count))
            }
            try commit(outbox + [item])
            return item
        } catch {
            removeFiles(item.files)
            throw Failure.input("Не удалось сохранить изменение на устройстве. Проверьте свободное место.")
        }
    }

    func upload(_ file:PendingWrite.File, for item:PendingWrite, scope:Scope) throws -> MediaFile {
        guard binding(scope) == item.space, outbox.contains(where:{ $0.key == item.key }) else { throw CancellationError() }
        let data = try readSealed(file.slot)
        guard data.count == file.size else { throw Failure.invalid }
        return MediaFile(bytes:data,type:file.mime)
    }

    func uploaded(_ ids:[String], item:PendingWrite, scope:Scope) throws {
        guard binding(scope) == item.space, let index = outbox.firstIndex(where:{ $0.key == item.key }) else { throw CancellationError() }
        var next = outbox
        next[index].body["files"] = .list(ids.map(Value.s))
        try commit(next)
    }

    func acknowledge(_ item:PendingWrite, scope:Scope, id:String, version:String?) throws {
        guard binding(scope) == item.space, let index = outbox.firstIndex(where:{ $0.key == item.key }) else { throw CancellationError() }
        var next = outbox
        next.remove(at:index)
        for i in next.indices where next[i].space == item.space {
            next[i].replace(item.target,with:id,version:version)
        }
        try commit(next)
        removeFiles(item.files)
    }

    func discard(_ item:PendingWrite, scope:Scope) throws {
        guard binding(scope) == item.space else { throw CancellationError() }
        var skipped = Set<String>(), files = [PendingWrite.File]()
        let keep = outbox.filter { op in
            guard op.space == item.space else { return true }
            let refs = [op.target,op.body["details"]?.fields["taskListId"]?.text,op.body["details"]?.fields["shoppingListId"]?.text] +
                ["tripId","taskId","albumId","placeEntryId","bookingId","entryId","calendarEventId","coverPhotoId","room","target","album","list"].map { op.body[$0]?.text ?? op.query[$0] }
            if op.key == item.key || !skipped.isDisjoint(with:refs.compactMap { $0 }) || !skipped.isDisjoint(with:op.body["photos"]?.items.map(\.text) ?? []) {
                skipped.insert(op.target)
                files += op.files
                return false
            }
            return true
        }
        try commit(keep)
        removeFiles(files)
    }
}

extension SyncPage {
    mutating func project(_ item:PendingWrite, path:String, query:[String:String]) {
        let data = item.body
        if path == Resource.entries.path, item.resource == Resource.shopping.path,
           item.method == "DELETE", item.query["deleteItems"] == "1" {
            payload["entries"] = .list((payload["entries"]?.items ?? []).filter { entry in
                let row = entry.fields
                return (row["shoppingListId"] ?? row["details"]?.fields["shoppingListId"])?.text != item.target
            })
            return
        }
        if path == Resource.albums.path, item.resource == Resource.photos.path,
           item.created, let albumID = data["albumId"] {
            payload["albums"] = .list((payload["albums"]?.items ?? []).map { album in
                var row = album.fields
                guard row["id"] == albumID, row["visibility"] == data["visibility"] else { return album }
                let count = Int(row["photoCount"]?.text ?? "") ?? 0
                row["photoCount"] = .number(Double(count + 1))
                if row["coverUrl"]?.text.isEmpty != false {
                    row["coverUrl"] = .s(Resource.photos.path + "/" + item.key)
                }
                return .object(row)
            })
            return
        }
        let group: String
        switch item.resource {
        case Resource.tripItems.path where path == Resource.trips.path:
            switch data["type"]?.text ?? item.query["type"] {
            case "booking": group = "bookings"
            case "task": group = "tasks"
            case "packing": group = "packing"
            case "itinerary": group = "itinerary"
            default: return
            }
        case path:
            switch path {
            case Resource.events.path: group = "events"
            case Resource.entries.path: group = "entries"
            case Resource.trips.path: group = "trips"
            case Resource.tasks.path, Resource.shopping.path: group = "lists"
            case Resource.albums.path: group = "albums"
            case Resource.photos.path: group = "photos"
            case PendingWrite.documents:
                guard item.query["bookingId"] == query["bookingId"] else { return }
                group = "attachments"
            case Resource.finance.path:
                switch data["kind"]?.text ?? item.query["kind"] {
                case "expense": group = "expenses"
                case "settlement": group = "settlements"
                case "budget": group = "budgets"
                default: return
                }
            default: return
            }
        default: return
        }
        var rows = payload[group]?.items ?? []
        let index = rows.firstIndex { $0.fields["id"]?.text == item.target }
        if item.method == "DELETE" {
            rows.removeAll { $0.fields["id"]?.text == item.target }
            payload[group] = .list(rows)
            return
        }
        guard index != nil || (item.created && query["cursor"] == nil && (query["offset"] ?? "0") == "0") else { return }
        var row = index.map { rows[$0].fields } ?? [:]
        row.merge(data) { _, value in value }
        row["id"] = .s(item.target)
        if let done = data["completed"] {
            row["completedAt"] = done == .flag(true) ? .s(Dates.instant(Date())) : .null
        }
        if group == "lists" { row["previousName"] = nil }
        if group == "entries" {
            let details = row["details"]?.fields
            for key in ["shoppingListId","taskListId"] {
                if let value = details?[key] { row[key] = value }
            }
            if let kind = query["kind"], row["kind"]?.text != kind { return }
            if let category = query["category"], row["collectionCategory"]?.text != category { return }
        }
        if group == "events", let start = data["startsAt"] {
            row["occurrenceStart"] = start
            row["occurrenceEnd"] = data["endsAt"]
            row["canEdit"] = .flag(true)
        }
        if group == "trips" {
            if data["action"] == "archive" { row["status"] = "archived" }
            if data["action"] == "restore" { row["status"] = "planned" }
        }
        if group == "albums" {
            if item.created { row["photoCount"] = .number(0) }
            if let cover = data["coverPhotoId"] {
                row["coverUrl"] = cover == .null ? .null : .s(Resource.photos.path + "/" + cover.text + "?variant=thumbnail")
            }
        }
        if group == "photos" || group == "albums" {
            if item.created {
                row["isMine"] = .flag(true)
                if row["visibility"] == nil { row["visibility"] = "shared" }
                if group == "photos" {
                    row["url"] = .s(Resource.photos.path + "/" + item.key)
                    row["isFavorite"] = .flag(false)
                    if let album = data["albumId"] { row["albumIds"] = .list([album]) }
                }
            }
            if let scope = query["scope"], ["shared","private"].contains(scope), row["visibility"]?.text != scope { return }
            if let id = query["photoId"], id != item.target { return }
            if query["favorite"] == "1" && row["isFavorite"] != .flag(true) { return }
        }
        if group == "attachments", let file = item.files.first {
            row["fileName"] = .s(file.name)
            row["contentType"] = .s(file.mime)
            row["byteSize"] = .number(Double(file.size))
        }
        for field in ["tripId","shoppingListId","albumId"] {
            if let filter = query[field], row[field]?.text != filter && !(row[field+"s"]?.items.contains(.s(filter)) ?? false) {
                if let index { rows.remove(at:index); payload[group] = .list(rows) }
                return
            }
        }
        if let index { rows[index] = .object(row) }
        else { rows.insert(.object(row),at:0) }
        payload[group] = .list(rows)
    }
}
