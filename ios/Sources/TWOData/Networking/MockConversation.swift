#if TWO_MOCK || SWIFT_PACKAGE
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Confined to a synthetic transport. Real builds do not link the fixture.
final class MockConversation {
    static let listID = "9a20500e-e910-433d-a993-cfa8a2183567"
    let id = UUID().uuidString.lowercased()
    var messages = [Fields]()
    var muted = false
    var revision = 0
    var seen = 0
    var archived = false
    var hidden = false
    private var uploads = [String:Fields]()
    private var blobs = [String:Data]()

    init(long:Bool) {
        seen = long ? 82 : 0
        for index in 1...(long ? 85 : 2) {
            let text = index == 1 ? "Предлагаю встретить рассвет" : index == 2 ? "А потом на завтрак?" : "Идея на выходные · \(index)"
            var msg = row(text,mine:index.isMultiple(of:2))
            if index == 2 && long { msg["card"] = .object(CardRef(.shopping,Self.listID).fields) }
            messages.append(msg)
        }
    }

    private func row(_ text:String,mine:Bool) -> Fields {
        ["id":.s(UUID().uuidString.lowercased()),"seq":.s(String(messages.count+1)),
         "createdAt":.s(Dates.instant(Date())),"mine":.flag(mine),"text":.s(text),"deleted":.flag(false),
         "version":.number(1),"files":.list([]),"reactions":.list([]),"pinned":.flag(false)]
    }

    private func allCards(_ tables:[String:[Fields]]) -> [Fields] {
        var result = [Fields]()
        for key in ["events","trips","photos","albums","items","expense",Resource.shopping.rawValue,"entries"] {
            for source in tables[key] ?? [] {
                guard let id = source["id"]?.text, UUID(uuidString:id) != nil else { continue }
                let kind: CardKind
                switch key {
                case "events": guard source["visibility"] == "partner" else { continue }; kind = .event
                case "trips": kind = .trip
                case "items": guard source["visibility"] == "partner" else { continue }; kind = .wish
                case "photos","albums":
                    guard source["visibility"] == "shared" else { continue }
                    kind = key == "photos" ? .photo : .album
                case "expense": kind = .expense
                case "entries":
                    let value = source["kind"] == "collection" ? source["collectionCategory"] : source["kind"]
                    guard let module = Module(rawValue:value?.text ?? ""), let type = CardKind.entry(module) else { continue }
                    kind = type
                default: kind = .shopping
                }
                var item: Fields = ["ref":.object(CardRef(kind,id).fields),"info":""]
                item["title"] = source["name"] ?? source["title"] ?? source["caption"] ?? .s(kind.title)
                if kind == .shopping {
                    let rows = (tables["entries"] ?? []).filter { $0["shoppingListId"]?.text == id }
                    let n = rows.filter { !($0["completedAt"]?.text ?? "").isEmpty || $0["details"]?.fields["purchased"] == .flag(true) }.count
                    item["info"] = .s("Куплено \(n) из \(rows.count)")
                }
                if kind == .event {
                    item["date"] = source["startsAt"]
                    item["ref"] = .object(CardRef(kind,id,anchor:source["seriesOccurrenceStart"]?.text).fields)
                }
                if kind == .task { item["done"] = .flag(source["details"]?.fields["status"] == "done") }
                if kind == .link || kind == .place { item["url"] = source["url"] }
                if kind == .photo { item["image"] = source["url"] }
                result.append(item)
            }
        }
        return result
    }

    func answer(_ request:URLRequest,params:[String:String],fields:Fields,tables:inout [String:[Fields]]) throws -> Reply {
        func response(_ data:Fields,_ status:Int = 200) throws -> Reply {
            let wrapper: Fields = ["version":.number(1),"data":.object(data)]
            return Reply(status:status,data:try JSONEncoder().encode(wrapper))
        }
        guard let path = request.url?.path.components(separatedBy:"/api/messaging/").last else { throw Failure.invalid }
        let method = request.httpMethod
        let unread = messages.dropFirst(seen).filter { $0["mine"] == .flag(false) && $0["deleted"] != .flag(true) }.count
        let ok: Fields = ["ok":.flag(true)]
        if path == "unread" { return try response(["unread":.number(Double(unread))]) }
        if path == "conversations" {
            let item: Fields = ["id":.s(id),"partner":"Миша","unread":.number(Double(unread)),
                "muted":.flag(muted),"archived":.flag(archived),"preview":messages.last?["text"] ?? ""]
            return try response(["items":.list(hidden ? [] : [.object(item)]),"state":archived ? "waiting" : "ready"])
        }
        let prefix = "conversations/" + id + "/"
        let sync = path == "sync" && params["conversation"] == id
        guard path.hasPrefix(prefix) || sync else { return try response([:],404) }
        let action = String(path.dropFirst(prefix.count))
        if sync || (action == "messages" && method == "GET") {
            let first = max(0,Int(params["cursor"] ?? "0") ?? 0)
            let end = max(0,min(messages.count,(Int(params["before"] ?? "") ?? (messages.count+1))-1))
            let unseen = params["fromUnread"] == "1" && !archived && seen < messages.count
            let start = min(end,sync ? first : max(0,unseen ? seen-10 : end-40))
            let page = messages[start..<end].prefix(40)
            let changes = sync && params["revision"] != String(revision) ? messages.filter { $0["changed"] != nil } : []
            var data: Fields = ["id":.s(id),"partner":"Миша","archived":.flag(archived),"hidden":.flag(hidden),
                "messages":.list(page.map(Value.object)),"changes":.list(changes.map(Value.object)),
                "pins":.list(messages.filter { $0["pinned"] == .flag(true) }.map(Value.object)),"typing":.flag(false),
                "muted":.flag(muted),"unread":.number(Double(unread)),"last":.s(String(messages.count)),
                "more":.flag(sync ? end > start+40 : start>0),"revision":.s(String(revision)),"seen":.s(String(seen))]
            data["cursor"] = page.last?["seq"] ?? .s(String(first))
            data["peerSeen"] = "0"; data["peerDelivered"] = "0"
            return try response(data)
        }
        if action == "settings" {
            if archived { hidden = fields["hidden"] == .flag(true) } else { muted = fields["muted"] == .flag(true) }
            return try response(ok)
        }
        if action == "search" {
            let q = fields["query"]?.text ?? ""
            let before = Int(fields["before"]?.text ?? "") ?? (messages.count+1)
            let rows = messages.reversed().filter { (Int($0["seq"]?.text ?? "") ?? 0) < before && $0["deleted"] != .flag(true) }
            let matches = rows.prefix(40).filter { $0["text"]?.text.localizedCaseInsensitiveContains(q) == true }
            return try response(["items":.list(matches.map(Value.object)),"before":rows.count > 40 ? rows[39]["seq"] ?? .null : .null])
        }
        if action.hasPrefix("files/") {
            let key = String(action.dropFirst(6))
            guard let meta = uploads[key] else { return try response([:],404) }
            if method == "GET", let data = blobs[key] {
                return Reply(status:200,data:data,type:meta["mime"]?.text ?? "")
            }
            guard !archived && method == "PUT" else { return try response([:],403) }
            blobs[key] = request.httpBody
            return try response(["id":.s(key)])
        }
        if archived { return try response(["error":"archived"],409) }
        switch action {
        case "read","delivered":
            guard let n = Int(fields["throughSeq"]?.text ?? ""), n <= messages.count else { return try response([:],400) }
            if action == "read" { seen = max(seen,n) }
            return try response(["seen":.s(String(seen)),"delivered":.s(String(n))])
        case "typing": return try response(ok)
        case "uploads":
            let key = UUID().uuidString.lowercased()
            let mime = fields["mime"]?.text ?? ""
            var info = fields
            info["id"] = .s(key)
            info["kind"] = mime.hasPrefix("audio/") ? "voice" : mime.hasPrefix("video/") ? "video" : mime.hasPrefix("image/") ? "photo" : "document"
            uploads[key] = info
            return try response(["id":.s(key)])
        case "cancel":
            let key = fields["id"]?.text ?? ""
            uploads[key] = nil; blobs[key] = nil
            return try response(ok)
        case "cards":
            if let ref = fields["complete"], ref.fields["type"] == "task",
               let i = tables["entries"]?.firstIndex(where:{ $0["id"] == ref.fields["id"] && $0["collectionCategory"] == "task" }) {
                var details = tables["entries"]?[i]["details"]?.fields ?? [:]
                details["status"] = "done"; tables["entries"]?[i]["details"] = .object(details)
            }
            let available = allCards(tables)
            if let refs = fields["refs"]?.items ?? fields["complete"].map({ [$0] }) {
                return try response(["items":.list(refs.map { ref in available.first { $0["ref"] == ref }.map(Value.object) ?? .null })])
            }
            let category = fields["category"]?.text ?? "", q = fields["q"]?.text ?? ""
            let matches = available.filter {
                (category.isEmpty || $0["ref"]?.fields["type"]?.text == category) &&
                (q.isEmpty || $0["title"]?.text.localizedCaseInsensitiveContains(q) == true)
            }
            return try response(["items":.list(matches.prefix(24).map(Value.object))])
        case "messages":
            if let existing = messages.first(where:{ $0["clientMessageId"] == fields["clientMessageId"] }) {
                return try response(["message":.object(existing)])
            }
            if let ref = fields["card"], !allCards(tables).contains(where:{ $0["ref"] == ref }) { return try response([:],404) }
            var item = row(fields["text"]?.text ?? "",mine:true)
            item["clientMessageId"] = fields["clientMessageId"]
            item["card"] = fields["card"]
            let ids = fields["files"]?.items ?? []
            guard ids.allSatisfy({ blobs[$0.text] != nil }) else { return try response([:],409) }
            item["files"] = .list(ids.compactMap { uploads[$0.text].map(Value.object) })
            if let reply = fields["replyId"], let prior = messages.first(where:{ $0["id"] == reply }) {
                item["replyId"] = reply
                item["quote"] = .object(["id":reply,"mine":prior["mine"] ?? .flag(false),"text":prior["text"] ?? ""])
            }
            messages.append(item)
            return try response(["message":.object(item)])
        case "actions":
            guard let i = messages.firstIndex(where:{ $0["id"] == fields["messageId"] }) else { return try response([:],404) }
            let op = fields["op"]?.text ?? ""
            var msg = messages[i]
            if ["edit","delete"].contains(op) {
                guard msg["mine"] == .flag(true) else { return try response([:],403) }
                guard msg["version"] == fields["version"] else { return try response([:],409) }
            }
            switch op {
            case "edit":
                msg["text"] = fields["text"]
                msg["version"] = .number((Double(msg["version"]?.text ?? "") ?? 1)+1)
            case "delete","hide":
                msg["deleted"] = .flag(true); msg["hidden"] = .flag(op == "hide")
                msg["text"] = ""; msg["card"] = nil; msg["pinned"] = .flag(false)
                for file in msg["files"]?.items ?? [] { blobs[file.fields["id"]?.text ?? ""] = nil }
                msg["files"] = .list([])
            case "reaction":
                let symbol = fields["symbol"] ?? ""
                msg["reactions"] = .list(symbol == "" ? [] : [.object(["mine":.flag(true),"symbol":symbol])])
            case "pin","unpin":
                if op == "pin" && messages.filter({ $0["pinned"] == .flag(true) }).count >= 10 {
                    return try response(["error":"pin_limit"],409)
                }
                msg["pinned"] = .flag(op == "pin")
            default: return try response([:],400)
            }
            revision += 1
            msg["changed"] = .number(Double(revision))
            messages[i] = msg
            return try response(ok)
        default: return try response([:],404)
        }
    }
}
#endif
