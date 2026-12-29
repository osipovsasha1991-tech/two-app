import Foundation

enum ChatFault: Error { case resync, archived }

enum CardKind: String, Codable, CaseIterable {
    case event, task, wish, trip, photo, album, place, recipe, shopping, expense, goal, habit, note, link, media, collection
    var title: String {
        switch self {
        case .event: return "Событие календаря"
        case .wish: return "Желание"
        case .trip: return "Путешествие"
        case .photo: return "Фотография"
        case .album: return "Альбом"
        case .expense: return "Расход"
        case .collection: return "Коллекция"
        case .media: return "Книга или фильм"
        default: return Module(rawValue:rawValue)?.title ?? "Объект"
        }
    }

    static func entry(_ module: Module) -> CardKind? {
        switch module {
        case .shopping,.travel,.plan,.memory,.trips,.finance: return nil
        case .other,.custom,.date_idea: return .collection
        case .legacyGoal: return .goal
        default: return CardKind(rawValue:module.rawValue)
        }
    }
}

struct CardRef: Hashable, Codable {
    let v: Int
    let type: String
    let id: String
    var anchor: String?
    init(_ kind: CardKind, _ id: String, anchor: String? = nil) {
        v = 1; type = kind.rawValue; self.id = id; self.anchor = anchor
    }
    var kind: CardKind? { CardKind(rawValue:type) }
    var valid: Bool {
        guard v == 1, kind != nil, UUID(uuidString:id)?.uuidString.lowercased() == id else { return false }
        guard let anchor else { return true }
        return kind == .event && Dates.parse(anchor).map(Dates.instant) == anchor
    }
    var fields: Fields {
        var result: Fields = ["v":.number(1),"type":.s(type),"id":.s(id)]
        if let anchor { result["anchor"] = .s(anchor) }
        return result
    }
}

struct LiveCard: Codable, Identifiable, Equatable {
    let ref: CardRef
    let title, info: String
    var date: String?
    var done: Bool?
    var url, image: String?
    var id: CardRef { ref }
    var external: URL? {
        guard ref.kind == .link || ref.kind == .place, let url, let link = URL(string:url),
              link.scheme == "https", link.host?.isEmpty == false, link.user == nil, link.password == nil else { return nil }
        return link
    }
    var preview: String? {
        guard let image, ref.valid else { return nil }
        if ref.kind == .wish { return image == "/api/profile/wishlist/image?itemId="+ref.id ? image : nil }
        guard [.photo,.album,.recipe,.place,.trip].contains(ref.kind),
              image.range(of:#"^/api/couples/photos/[0-9a-f-]{36}(\?variant=thumbnail)?$"#,options:.regularExpression) != nil
        else { return nil }
        return image
    }
    var target: Destination? {
        guard ref.valid, let kind = ref.kind else { return nil }
        switch kind {
        case .wish: return .wish(ref.id)
        case .shopping: return .shoppingList(ref.id)
        case .trip: return .trip(ref.id)
        case .expense: return .expense(ref.id)
        case .album: return .gallery(ref.id)
        case .event:
            guard let date, Dates.parse(date) != nil else { return nil }
            return .sharedEvent(ref.id,date,ref.anchor)
        case .photo: return .sharedPhoto(ref.id)
        case .collection: return .lookup(ref.id)
        default:
            guard let module = Module(rawValue:ref.type) else { return nil }
            return .sharedEntry(module,ref.id)
        }
    }
}

struct ChatList: Codable {
    struct Item: Codable, Identifiable {
        let id: String
        let archived: Bool
        let unread: Int
        var hint, partner, preview, time, closedAt: String?
        var muted: Bool?
    }
    var items: [Item]
    let state: String
    var nextBefore: String?

    func target(id: String?, hint: String?) -> Item? {
        items.first { row in
            !row.archived && (hint != nil ? row.hint == hint : id == nil || row.id == id)
        }
    }
}

struct ChatFile: Codable, Identifiable, Equatable {
    let id, kind, mime, name: String
    let size: Int
    var duration: Double?
    var thumbnail: Bool?
}
struct ChatMessage: Codable, Identifiable, Equatable {
    struct Quote: Codable, Equatable { let id: String; let text: String; let mine: Bool }
    struct Reaction: Codable, Equatable { let mine: Bool; let symbol: String }
    let id, seq, createdAt: String
    let mine: Bool
    var clientMessageId: String?
    var text = ""
    var version = 1
    var card: CardRef?
    var files: [ChatFile] = []
    var quote: Quote?
    var replyId: String?
    var pinned = false
    var deleted = false
    var hidden = false
    var reactions: [Reaction] = []
    var unknown = false
    var number: Int64 { Int64(seq) ?? -1 }
    var snippet: String {
        if deleted || hidden { return "Сообщение удалено" }
        if unknown { return "Сообщение недоступно" }
        return card?.kind?.title ?? (!text.isEmpty ? text : files.first?.name ?? "Вложение")
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy:CodingKeys.self)
        id = try c.decode(String.self,forKey:.id)
        seq = try c.decode(String.self,forKey:.seq)
        mine = try c.decode(Bool.self,forKey:.mine)
        createdAt = try c.decode(String.self,forKey:.createdAt)
        version = try c.decode(Int.self,forKey:.version)
        hidden = try c.decodeIfPresent(Bool.self,forKey:.hidden) ?? false
        deleted = try c.decodeIfPresent(Bool.self,forKey:.deleted) ?? false
        guard !deleted && !hidden else { return }
        let ref = try? c.decode(CardRef.self,forKey:.card)
        if c.contains(.card), (try? c.decodeNil(forKey:.card)) != true, ref?.valid != true {
            unknown = true; return
        }
        guard let value = try? c.decode(String.self,forKey:.text),
              let attachments = try? c.decode([ChatFile].self,forKey:.files) else { unknown = true; return }
        text = value; files = attachments; card = ref
        clientMessageId = mine ? try? c.decode(String.self,forKey:.clientMessageId) : nil
        quote = try? c.decode(Quote.self,forKey:.quote)
        replyId = try? c.decode(String.self,forKey:.replyId)
        reactions = (try? c.decode([Reaction].self,forKey:.reactions)) ?? []
        pinned = (try? c.decode(Bool.self,forKey:.pinned)) ?? false
        unknown = value.isEmpty && files.isEmpty && ref == nil
    }
}

struct ChatPage: Codable, Equatable {
    let id, revision, cursor, seen, peerSeen, peerDelivered, last: String
    let messages, changes: [ChatMessage]
    let pins: [ChatMessage]?
    let archived, more: Bool
    let unread: Int
    var partner: String?
    var muted, hidden, typing, soundAllowed: Bool?
}

// Match the Web notification cadence. Never transmit the draft or keep the indicator
// alive on a timer after the person has stopped entering text.
struct ChatTyping {
    private var last:TimeInterval?
    mutating func change(nonempty:Bool, now:TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool? {
        if !nonempty {
            guard last != nil else { return nil }
            last = nil
            return false
        }
        guard last.map({ now - $0 >= 3 }) ?? true else { return nil }
        last = now
        return true
    }
}

struct ChatHistory: Codable {
    // Persist only the merged window. Never retain old edits from the wire page.
    func recent() -> ChatHistory? {
        guard let p = page, !p.archived, p.hidden != true else { return nil }
        var copy = self
        // Keep loaded older pages as well as the latest messages.
        copy.page = ChatPage(id:p.id, revision:p.revision, cursor:p.cursor, seen:p.seen,
            peerSeen:p.peerSeen, peerDelivered:p.peerDelivered, last:p.last, messages:[], changes:[],
            pins:nil, archived:false, more:copy.hasOlder, unread:p.unread, partner:p.partner, muted:p.muted)
        return copy
    }

    private(set) var rows: [ChatMessage] = []
    private(set) var page: ChatPage?
    private(set) var pins = [ChatMessage]()
    private(set) var hasOlder = false
    var firstUnread: String? {
        let seen = Int64(page?.seen ?? "0") ?? 0
        return rows.first { !$0.mine && !$0.hidden && !$0.deleted && $0.number > seen }?.id
    }
    var moreForward: Bool { page.map { $0.cursor != $0.last } ?? false }

    mutating func apply(_ value: ChatPage, older: Bool = false) throws {
        guard page == nil || value.id == page?.id, value.hidden != true,
              ChatRules.sequence(value.cursor), ChatRules.sequence(value.revision),
              (Int64(value.cursor) ?? -1) <= (Int64(value.last) ?? -1) else { throw Failure.blocked }
        if older && value.archived != page?.archived { throw ChatFault.resync }
        if older, let page, (Int64(value.revision) ?? -1) < (Int64(page.revision) ?? 0) {
            // A delayed page may contain a message hidden or removed by a newer sync.
            throw ChatFault.resync
        }
        if older && value.more && (value.messages.first?.number ?? .max) >= (rows.first?.number ?? .max) {
            throw Failure.invalid
        }
        if !older, let page {
            guard (Int64(value.cursor) ?? -1) >= (Int64(page.cursor) ?? 0),
                  (Int64(value.revision) ?? -1) >= (Int64(page.revision) ?? 0) else { throw ChatFault.resync }
        }
        var byID = Dictionary(uniqueKeysWithValues:rows.map { ($0.id,$0) })
        for item in value.messages + value.changes {
            guard item.number > 0 else { throw Failure.invalid }
            if let current = byID[item.id] {
                guard current.seq == item.seq else { throw Failure.invalid }
                if current.deleted || current.version > item.version { continue }
            } else if item.number < (value.messages.first?.number ?? .max), item.number < (rows.first?.number ?? .max) {
                continue // A change outside the loaded window must not move the older-page cursor.
            }
            byID[item.id] = item
        }
        let ordered = byID.values.sorted { $0.number < $1.number }
        guard Set(ordered.map(\.seq)).count == ordered.count else { throw Failure.invalid }
        rows = ordered.map { item in
            var item = item
            if let id = item.replyId, let source = byID[id] {
                if source.deleted || source.hidden || source.unknown { item.quote = nil }
                else if item.quote != nil {
                    item.quote = .init(id:id,text:String(source.snippet.unicodeScalars.prefix(100)),mine:source.mine)
                }
            }
            return item
        }
        if older || page == nil { hasOlder = value.more }
        if !older { page = value }
        if let pins = value.pins { self.pins = pins.filter { !$0.deleted && !$0.hidden } }
    }
}

enum ChatRules {
    static let reactions = ["❤️","👍","😍","😂","🔥","🥰","😢","😮","👏","💚","🙏","🎉"]
    static func sequence(_ value: String) -> Bool {
        value.range(of:#"^(0|[1-9][0-9]{0,17})$"#,options:.regularExpression) != nil
    }
    static func valid(_ text: String, card: CardRef? = nil, files: Bool = false) -> Bool {
        guard !text.contains("\0"), text.unicodeScalars.count <= 8000, text.utf8.count <= 32000,
              !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || (text.isEmpty && (card != nil || files)) else { return false }
        guard let card else { return true }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let body: Fields = ["ref":.object(card.fields),"text":.s(text)]
        return card.valid && !files && ((try? encoder.encode(body).count) ?? 32001) + "\0two:card:".utf8.count <= 32000
    }
    static let types = ["jpg":"image/jpeg","jpeg":"image/jpeg","png":"image/png","webp":"image/webp",
        "heic":"image/heic","heif":"image/heif","txt":"text/plain","pdf":"application/pdf","mp4":"video/mp4",
        "mov":"video/quicktime","webm":"video/webm","m4a":"audio/mp4","weba":"audio/webm",
        "docx":"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx":"application/vnd.openxmlformats-officedocument.presentationml.presentation"]
    static func mime(_ name: String) throws -> String {
        guard name.utf16.count <= 160, name.contains("."),
              name.range(of:#"[\p{C}/\\<>":|?*]"#,options:.regularExpression) == nil,
              let value = types[(name as NSString).pathExtension.lowercased()] else {
            throw Failure.input("Проверьте имя и формат файла.")
        }
        return value
    }
    static let mib = 1_048_576
    static func check(_ sizes: [Int], used: Int = 0, duration: Double? = nil) throws {
        guard sizes.count <= 10, sizes.allSatisfy({ (1...8*mib).contains($0) }),
              sizes.reduce(0,+) <= 32*mib, used >= 0, used <= 512*mib - sizes.reduce(0,+),
              duration.map({ $0 > 0 && $0 <= 600 }) ?? true else {
            throw Failure.input("До 10 файлов по 8 МиБ, всего 32 МиБ. Аудио и видео до 10 минут.")
        }
    }
}

struct Outgoing: Equatable {
    let clientID: String
    let text: String
    var files: [String] = []
    var reply: String?
    var card: CardRef?
    func body() throws -> Fields {
        guard UUID(uuidString:clientID) != nil, ChatRules.valid(text,card:card,files:!files.isEmpty),
              files.count <= 10, Set(files).count == files.count,
              (files + [reply].compactMap { $0 }).allSatisfy({ UUID(uuidString:$0) != nil }) else {
            throw Failure.input("Проверьте сообщение, ответ и вложения. До 8 000 символов.")
        }
        var fields: Fields = ["clientMessageId":.s(clientID),"text":.s(text),"files":.list(files.map(Value.s))]
        if let reply { fields["replyId"] = .s(reply) }
        if let card { fields["card"] = .object(card.fields) }
        return fields
    }
}

struct ChatAPI {
    let repo: Repository
    let scope: Scope
    struct Envelope<T:Decodable>: Decodable { let version: Int; let data: T }
    struct Identifier: Decodable { let id: String }
    struct Unread: Decodable { let unread: Int }
    struct Confirmation: Decodable { var ok: Bool?; var seen: String?; var delivered: String? }
    struct MessageReply: Decodable { let message: ChatMessage }
    struct Results: Decodable { let items: [ChatMessage]; let before: String? }
    struct Cards: Decodable { let items: [LiveCard?] }

    private func request<T:Decodable>(_ path: String, _ method: Method = .get, query: [String:String] = [:],
                                      body: Fields? = nil, file: Data? = nil) async throws -> T {
        let content = try body.map { try JSONEncoder().encode($0) }
        let answer = try await repo.messageRequest(scope,path:path,method:method,query:query,body:content ?? file,
                                                   type:file == nil ? nil : "application/octet-stream")
        guard answer.type == "application/json", let result = try? JSONDecoder().decode(Envelope<T>.self,from:answer.data),
              result.version == 1 else { throw Failure.invalid }
        return result.data
    }
    private func root(_ id: String) throws -> String {
        guard UUID(uuidString:id) != nil else { throw Failure.invalid }
        return "conversations/" + id + "/"
    }
    func unread() async throws -> Int {
        let res: Unread = try await request("unread")
        return res.unread
    }
    func list(before:String? = nil) async throws -> ChatList {
        let list:ChatList = try await request("conversations",query:before.map { ["before":$0] } ?? [:])
        if before == nil { await repo.cache.saveChats(list, scope:scope) }
        return list
    }
    func current() async throws -> String {
        let result = try await list()
        if let id = result.items.first(where:{ !$0.archived })?.id { return id }
        guard result.state == "needs_initialization" else { throw Failure.unavailable }
        let created: Identifier = try await request("conversations/couple",.post,body:[:])
        return created.id
    }
    func page(_ id:String, before:String? = nil, after:ChatPage? = nil) async throws -> ChatPage {
        let result: ChatPage
        if let after {
            guard after.id == id else { throw Failure.blocked }
            result = try await request("sync",query:["conversation":id,"cursor":after.cursor,"revision":after.revision])
        } else {
            result = try await request(root(id)+"messages",query:before.map { ["before":$0] } ?? [:])
        }
        guard result.id == id && result.hidden != true else { throw Failure.blocked }
        return result
    }
    func search(_ id:String, query:String, before:String?) async throws -> Results {
        guard query.utf16.count <= 128, !query.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { throw Failure.invalid }
        return try await request(root(id)+"search",.post,body:["query":.s(query),"before":.optional(before)])
    }
    func send(_ id:String, _ outgoing:Outgoing) async throws -> ChatMessage {
        let result: MessageReply = try await request(root(id)+"messages",.post,body:outgoing.body())
        guard result.message.mine, result.message.clientMessageId == outgoing.clientID else { throw Failure.invalid }
        return result.message
    }
    func action(_ id:String, _ msg:ChatMessage, _ op:String, value:String = "") async throws {
        guard !msg.deleted, !msg.hidden, ["pin","unpin","edit","delete","reaction","hide"].contains(op),
              msg.mine || !["edit","delete"].contains(op) else { throw Failure.blocked }
        var body: Fields = ["op":.s(op),"version":.number(Double(msg.version)),"messageId":.s(msg.id)]
        if op == "reaction" {
            guard value.isEmpty || ChatRules.reactions.contains(value) else { throw Failure.invalid }
            body["symbol"] = .s(value)
        }
        if op == "edit" {
            guard ChatRules.valid(value,card:msg.card,files:!msg.files.isEmpty) else { throw Failure.invalid }
            body["text"] = .s(value)
        }
        try await confirm(root(id)+"actions",body)
    }
    func settings(_ id:String, archived:Bool, mute:Bool, hours:Int = 0) async throws {
        guard [0,1,8,24].contains(hours), mute || hours == 0 else { throw Failure.invalid }
        var body: Fields = archived ? ["hidden":.flag(true)] : ["muted":.flag(mute)]
        if hours > 0 && !archived { body["hours"] = .number(Double(hours)) }
        try await confirm(root(id)+"settings",body,method:.patch)
    }
    func acknowledge(_ id:String, through:String, read:Bool) async throws {
        guard ChatRules.sequence(through) else { throw Failure.invalid }
        let reply: Confirmation = try await request(root(id)+(read ? "read" : "delivered"),.post,body:["throughSeq":.s(through)])
        guard let seq = read ? reply.seen : reply.delivered, (Int64(seq) ?? -1) >= (Int64(through) ?? 0) else { throw Failure.invalid }
    }
    func typing(_ id:String, active:Bool) async throws {
        try await confirm(root(id)+"typing",["active":.flag(active)])
    }
    private func confirm(_ path:String, _ body:Fields, method:Method = .post) async throws {
        let reply: Confirmation = try await request(path,method,body:body)
        guard reply.ok == true else { throw Failure.invalid }
    }
    func upload(_ id:String, client:String, name:String, bytes:Data, position:Int? = nil) async throws -> String {
        try ChatRules.check([bytes.count])
        let target = try root(id)
        var details:Fields = ["name":.s(name),"mime":.s(try ChatRules.mime(name)),
            "size":.number(Double(bytes.count)),"clientMessageId":.s(client)]
        if let position { details["offlinePosition"] = .number(Double(position)) }
        let file: Identifier = try await request(target+"uploads",.post,body:details)
        guard UUID(uuidString:file.id) != nil else { throw Failure.invalid }
        do {
            try Task.checkCancellation()
            let answer: Identifier = try await request(target+"files/"+file.id,.put,file:bytes)
            guard answer.id == file.id else { throw Failure.invalid }
            return file.id
        } catch {
            if position == nil { await Task { try? await cancel(id,file.id) }.value }
            throw error
        }
    }
    func cancel(_ id:String,_ file:String) async throws {
        try await confirm(root(id)+"cancel",["id":.s(file)])
    }
    func thumbnail(_ id:String,_ file:ChatFile) async throws -> Data {
        guard file.kind == "photo",file.thumbnail == true,UUID(uuidString:file.id) != nil else { throw Failure.blocked }
        if let hit = await repo.cache.media(id,file,thumb:true,scope:scope) { return hit }
        let answer = try await repo.messageRequest(scope,path:root(id)+"files/"+file.id,method:.get,
                                                   query:["thumb":"1"],body:nil,type:nil)
        guard answer.type == "image/webp" else { throw Failure.invalid }
        try ChatRules.check([answer.data.count])
        await repo.cache.saveMedia(answer.data,id,file,thumb:true,scope:scope)
        return answer.data
    }
    func download(_ id:String,_ file:ChatFile) async throws -> Data {
        guard UUID(uuidString:file.id) != nil, try ChatRules.mime(file.name) == file.mime else { throw Failure.blocked }
        try ChatRules.check([file.size],duration:file.duration)
        if let hit = await repo.cache.media(id,file,thumb:false,scope:scope) { return hit }
        let answer = try await repo.messageRequest(scope,path:root(id)+"files/"+file.id,method:.get,query:[:],body:nil,type:nil)
        guard answer.type == file.mime, answer.data.count == file.size else { throw Failure.invalid }
        await repo.cache.saveMedia(answer.data,id,file,thumb:false,scope:scope)
        return answer.data
    }
    func pick(_ id:String, category:CardKind?, query:String) async throws -> [LiveCard] {
        guard query.utf16.count <= 100, !query.contains("\0") else { throw Failure.invalid }
        let result: Cards = try await request(root(id)+"cards",.post,body:["category":.s(category?.rawValue ?? ""),"q":.s(query)])
        return result.items.compactMap { $0 }.filter { $0.ref.valid && (category == nil || $0.ref.kind == category) }
    }
    func resolve(_ id:String, _ refs:[CardRef], archived:Bool = false) async throws -> [CardRef:LiveCard] {
        if archived { return [:] }
        var seen = Set<CardRef>(), found = [CardRef:LiveCard]()
        let unique = refs.filter { $0.valid && seen.insert($0).inserted }
        for start in stride(from:0,to:unique.count,by:40) {
            try Task.checkCancellation()
            let group = unique[start...].prefix(40)
            let result: Cards = try await request(root(id)+"cards",.post,body:["refs":.list(group.map { .object($0.fields) })])
            guard result.items.count == group.count else { throw Failure.invalid }
            for (ref,item) in zip(group,result.items) {
                guard let item, item.ref.valid, ref.id == item.ref.id, ref.type == item.ref.type,
                      ref.anchor == nil || ref.anchor == item.ref.anchor else { continue }
                found[ref] = item
            }
        }
        return found
    }
    func complete(_ id:String, task:CardRef) async throws {
        guard task.kind == .task && task.valid else { throw Failure.blocked }
        let result: Cards = try await request(root(id)+"cards",.post,body:["complete":.object(task.fields)])
        guard let item = result.items.first ?? nil, item.ref == task, item.done == true else { throw Failure.conflict }
    }
}
