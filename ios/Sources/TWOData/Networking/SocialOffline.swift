import Foundation

// Keep only confirmed views in the encrypted session. Derive local views by
// replaying the scoped queue on every read, including after a cold launch.
enum Social {
    static let contacts = "/api/contacts"
    static let circles = "/api/circles"
    static let options = circles + "?options=1"
    static func source(_ album:String) -> String { options + (album.isEmpty ? "" : "&album=" + album) }
    static func room(_ id:String) -> String { circles + "?room=" + id }
    static let alias = circles + "#aliases"
    static func includes(_ path:String) -> Bool { path == contacts || path == circles }

    static func contactsView(_ value:Fields, _ queue:[PendingWrite]) -> Fields {
        var data = value
        var rows = data["contacts"]?.items ?? []
        for op in queue where op.resource == contacts {
            let b = op.body, id = b["id"]
            switch b["action"]?.text {
            case "save":
                data["profile"] = b["profile"]
                if b["profile"]?.fields["inbox"] == "closed" {
                    rows.removeAll { $0.fields["kind"] == "incoming" }
                    data["hasLink"] = .flag(false)
                    data["code"] = nil
                }
            case "issue","revoke":
                data["hasLink"] = .flag(b["action"] == "issue")
                data["code"] = b["localCode"]
            case "accept","pair":
                rows = rows.map { v in
                    var p = v.fields
                    if p["id"] == id {
                        if b["action"] == "accept" { p["kind"] = "friend" }
                        else { p["sharePair"] = b["enabled"] }
                    }
                    return .object(p)
                }
            case "decline","cancel","remove","block": rows.removeAll { $0.fields["id"] == id }
            case "unblock": data["blocked"] = .list(data["blocked"]?.items.filter { $0.fields["id"] != id } ?? [])
            default: break
            }
        }
        data["contacts"] = .list(rows)
        return data
    }

    static func empty() -> Fields {
        ["guests":.list([]),"members":.list([]),"notes":.list([]),"photos":.list([]),"debts":.list([])]
    }

    static func board(_ value:Fields, detail:Fields?, selected:String?, queue:[PendingWrite], sources:Fields) -> Fields {
        var result = value
        var rooms = value["rooms"]?.items.map(\.fields) ?? []
        var d = detail
        for op in queue where op.resource == circles {
            let b = op.body, action = b["action"]?.text ?? ""
            let id = action == "create" ? op.key : b["room"]?.text
            if action == "create" {
                let guests = (sources["friends"]?.items ?? []).filter { b["guests"]?.items.contains($0.fields["id"] ?? .null) == true }
                let room:Fields = ["id":.s(op.key),"title":b["kind"] == "direct" ? (guests.first?.fields["name"] ?? "Чат") : (b["title"] ?? ""),
                    "organizer":"Вы","seat":.s(op.key),"answer":"yes","place":b["place"] ?? "","kind":b["kind"] ?? "event",
                    "version":.number(1),"dates":b["dates"] ?? .list([]),"votes":b["dates"] ?? .list([]),
                    "additions":b["additions"] ?? .flag(false),"future":b["future"] ?? .flag(false),"owner":.flag(true),
                    "chatting":.flag(true),"unread":.flag(false)]
                rooms.insert(room,at:0)
                if selected == id {
                    d = empty()
                    d?["members"] = .list([.object(["id":.s(op.key),"name":"Вы","chatting":.flag(true)])])
                    d?["guests"] = .list(guests.map { .object(["id":$0.fields["id"] ?? .null,"name":$0.fields["name"] ?? "Гость","answer":"waiting","votes":.list([])]) })
                }
                continue
            }
            guard let i = rooms.firstIndex(where:{ $0["id"]?.text == id }) else { continue }
            if action == "cancel" { rooms.remove(at:i); if selected == id { d = nil }; continue }
            var r = rooms[i]
            switch action {
            case "answer","vote":
                r["answer"] = b["answer"] ?? "yes"
                r["votes"] = b["dates"] ?? .list([])
                if r["answer"] != "yes" { r["chatting"] = .flag(false); if selected == id { d = empty() } }
            case "freeze": r["future"] = .flag(false)
            case "read": r["unread"] = .flag(false)
            case "chat": r["chatting"] = b["enabled"]
            case "move":
                r["dates"] = b["dates"]; r["place"] = b["place"] ?? r["place"]
                r["version"] = .number((Double(r["version"]?.text ?? "") ?? 1)+1)
            default: break
            }
            rooms[i] = r
            guard selected == id, var view = d, let seat = r["seat"] else { continue }
            var lines = view["notes"]?.items ?? []
            if action == "post", !lines.contains(where: { $0.fields["id"]?.text == op.key }) {
                var note:Fields = ["id":.s(op.key),"author":seat,"marks":.list([]),"text":b["body"] ?? "",
                                   "kind":b["type"] ?? "item","time":b["sentAt"] ?? ""]
                note["amount"] = b["amount"]
                if note["amount"] != nil { view["debts"] = .list([]) }
                lines.append(.object(note))
            } else if action == "mark" {
                lines = lines.map { v in
                    var note = v.fields
                    if note["id"] == b["target"] {
                        var marks = note["marks"]?.items.filter { $0 != seat } ?? []
                        if b["enabled"] == .flag(true) { marks.append(seat) }
                        note["marks"] = .list(marks)
                    }
                    return .object(note)
                }
            } else if action == "erase" {
                lines.removeAll { $0.fields["id"] == b["target"] }
                view["debts"] = .list([])
            } else if action == "chat" || action == "move" {
                if action == "chat" && b["enabled"] == .flag(false) { lines.removeAll { $0.fields["kind"] == "message" } }
                view["members"] = .list((view["members"]?.items ?? []).compactMap { v in
                    var p = v.fields
                    if p["id"] == seat { if action == "chat" { p["chatting"] = b["enabled"] } }
                    else if action == "move" { return nil }
                    return .object(p)
                })
            } else if action == "revoke" || action == "unshare" {
                for key in ["members","photos","guests"] {
                    view[key] = .list((view[key]?.items ?? []).filter { $0.fields["id"] != b["target"] && $0.fields["author"] != b["target"] })
                }
            }
            view["notes"] = .list(lines)
            d = view
        }
        result["rooms"] = .list(rooms.map(Value.object))
        if let selected, rooms.contains(where: { $0["id"]?.text == selected }), let d {
            result["current"] = .s(selected); result["detail"] = .object(d)
        }
        return result
    }
}

extension OfflineCache {
    func snapshotFields(_ key:String, _ scope:Scope) -> Fields? {
        let previous:ReadResult<Fields>? = load(key:key,scope:scope)
        return previous?.value
    }

    func rememberSocial(_ result:Fields, key:String, scope:Scope, operation:PendingWrite? = nil) throws {
        guard result["account"]?.text == scope.user, binding(scope) != nil else { throw Failure.conflict }
        var data = result
        data["code"] = nil; data["preview"] = nil; data["confirmed"] = nil
        if key == Social.circles {
            guard case .list(let rooms) = data["rooms"] else { throw Failure.invalid }
            let old = snapshotFields(key,scope)?["rooms"]?.items ?? []
            for previous in old {
                guard let id = previous.fields["id"]?.text else { continue }
                let next = rooms.first { $0.fields["id"]?.text == id }?.fields
                if next == nil || ["seat","version","answer","chatting","access"].contains(where:{ previous.fields[$0] != next?[$0] }) {
                    forgetSocial(Social.room(id),scope)
                }
            }
            if let id = data["current"]?.text, let detail = data["detail"]?.fields {
                save(detail,key:Social.room(id),scope:scope)
                if let operation, operation.body["action"] == "create" {
                    var aliases = snapshotFields(Social.alias,scope) ?? [:]
                    aliases = aliases.filter { pair in rooms.contains { $0.fields["id"] == pair.value } }
                    aliases[operation.key] = .s(id)
                    save(aliases,key:Social.alias,scope:scope)
                }
            }
            data["detail"] = nil; data["current"] = nil
        }
        if key == Social.contacts, ["block","remove"].contains(operation?.body["action"]?.text ?? "") {
            for row in snapshotFields(Social.circles,scope)?["rooms"]?.items ?? [] {
                if let id = row.fields["id"]?.text { forgetSocial(Social.room(id),scope) }
            }
            forgetSocial(Social.circles,scope)
        }
        save(data,key:key,scope:scope)
    }

    func localBoard(_ id:String?, _ scope:Scope) throws -> Fields {
        guard let list = snapshotFields(Social.circles,scope) else { throw Failure.offline }
        let room = id.map { snapshotFields(Social.alias,scope)?[$0]?.text ?? $0 }
        let data = Social.board(list,detail:room.flatMap { snapshotFields(Social.room($0),scope) },
                                selected:room,queue:try pending(scope),sources:snapshotFields(Social.options,scope) ?? [:])
        if room != nil && data["detail"] == nil { throw Failure.input("Сначала откройте этот план с интернетом.") }
        return data
    }

    func containsPicture(_ id:String, _ scope:Scope) -> Bool {
        for r in snapshotFields(Social.circles,scope)?["rooms"]?.items ?? [] {
            guard r.fields["answer"] == "yes", let room = r.fields["id"]?.text else { continue }
            if snapshotFields(Social.room(room),scope)?["photos"]?.items.contains(where:{ $0.fields["id"]?.text == id }) == true { return true }
        }
        return false
    }
}

extension Store {
    var socialPending:Bool { queued.contains { Social.includes($0.resource) } }
    private func readSocial(_ key:String, scope:Scope) async throws {
        let cache = repository.cache
        guard !offline, let sync = await cache.binding(scope) else { return }
        let start = revision
        let url = URLComponents(string:key)
        let query = Dictionary(uniqueKeysWithValues:(url?.queryItems ?? []).map { ($0.name,$0.value ?? "") })
        do {
            let reply = try await client.raw(url?.path ?? key,query:query,sync:sync)
            let result = try JSONDecoder().decode(Fields.self,from:reply.data)
            guard workspace?.scope == scope, start == revision, !Task.isCancelled else { throw CancellationError() }
            try await cache.rememberSocial(result,key:query["room"] == nil ? key : Social.circles,scope:scope)
        } catch Failure.offline { offline = true }
        catch Failure.input(let message) {
            if query["room"] != nil { await cache.forgetSocial(key,scope) }
            throw Failure.input(message)
        }
    }

    private func writeSocial(_ path:String, _ fields:Fields, scope:Scope) async throws {
        guard fields["account"]?.text == scope.user else { throw Failure.blocked }
        let key = fields["request"].flatMap { UUID(uuidString:$0.text) } ?? UUID()
        var data = fields
        data["request"] = .s(key.uuidString.lowercased())
        try await submit(path:path,method:.post,body:data,key:key)
        guard workspace?.scope == scope else { throw CancellationError() }
        if let syncIssue, let failed = queued.first, failed.key == data["request"]?.text {
            // A rejected foreground edit stays in its form. Earlier offline
            // conflicts stay in the outbox for the user's review.
            if !sendingQueue && !busy { try await discardPending(failed) }
            throw Failure.input(syncIssue)
        }
    }

    func contacts(_ command:ContactCommand?) async throws -> ContactBook {
        guard syncAvailable, let scope = workspace?.scope else { return try await client.contacts(command) }
        if command?.action == "lookup" {
            guard !offline else { throw Failure.input("Чтобы проверить получателя, подключитесь к интернету.") }
            return try await client.contacts(command)
        }
        let cache = repository.cache
        var code:Value?
        if let command {
            var body = try JSONDecoder().decode(Fields.self,from:JSONEncoder().encode(command))
            if command.action == "save" {
                let old = await cache.snapshotFields(Social.contacts,scope) ?? [:]
                body["previous"] = Social.contactsView(old,queued)["profile"] ?? .null
            }
            if command.action == "issue" {
                code = .s((0..<32).map { _ in String(format:"%02x",UInt8.random(in:0...255)) }.joined())
                body["localCode"] = code
            }
            try await writeSocial(Social.contacts,body,scope:scope)
        } else { try await readSocial(Social.contacts,scope:scope) }
        guard let book = await cache.snapshotFields(Social.contacts,scope) else { throw Failure.offline }
        var result = Social.contactsView(book,queued)
        if let code { result["code"] = code }
        return try JSONDecoder().decode(ContactBook.self,from:JSONEncoder().encode(result))
    }

    func circles(room:String? = nil,command:Fields? = nil) async throws -> CircleBoard {
        guard syncAvailable, let scope = workspace?.scope else { return try await client.circles(room:room,command:command) }
        let cache = repository.cache
        var selected = room
        if var fields = command {
            let action = fields["action"]?.text
            selected = action == "create" ? fields["request"]?.text : action == "cancel" ? nil : fields["room"]?.text
            if fields["all"] == .flag(true), let album = fields["album"]?.text {
                guard let images = await cache.snapshotFields(Social.source(album),scope)?["images"]?.items else { throw Failure.offline }
                fields["albumSnapshot"] = .list(images.compactMap { $0.fields["id"] })
            }
            if action == "post" { fields["sentAt"] = .s(Dates.instant(Date())) }
            if let id = fields["room"]?.text {
                let data = try await cache.localBoard(id,scope)
                fields["room"] = data["current"]
                if let r = data["rooms"]?.items.first(where:{ $0.fields["id"] == data["current"] })?.fields {
                    if action == "answer" || action == "vote" { fields["before"] = r["answer"] }
                    if r["seat"] != data["current"] {
                        fields["seat"] = r["seat"]
                        if action == "post" || action == "photos" {
                            fields["participants"] = .list(data["detail"]?.fields["members"]?.items.compactMap { $0.fields["id"] } ?? [])
                        }
                    }
                }
            }
            try await writeSocial(Social.circles,fields,scope:scope)
        } else {
            if let id = room { selected = await cache.snapshotFields(Social.alias,scope)?[id]?.text ?? id }
            let local = queued.contains { $0.key == selected && $0.body["action"] == "create" }
            if !local { try await readSocial(selected.map(Social.room) ?? Social.circles,scope:scope) }
        }
        let result = try await cache.localBoard(selected,scope)
        return try JSONDecoder().decode(CircleBoard.self,from:JSONEncoder().encode(result))
    }

    func circleSources(album:String) async throws -> CircleSources {
        guard syncAvailable, let scope = workspace?.scope else { return try await client.circleSources(album:album) }
        let key = Social.source(album)
        try await readSocial(key,scope:scope)
        guard var fields = await repository.cache.snapshotFields(key,scope) else { throw Failure.input("Сначала откройте раздел с интернетом.") }
        if let book = await repository.cache.snapshotFields(Social.contacts,scope), queued.contains(where:{ $0.resource == Social.contacts }) {
            let data = Social.contactsView(book,queued)
            let partner = fields["friends"]?.items.filter { $0.fields["ownPartner"] == .flag(true) } ?? []
            fields["friends"] = .list(partner + (data["contacts"]?.items.filter { $0.fields["kind"] == "friend" } ?? []))
            fields["ready"] = .flag(data["profile"] != .null)
        }
        return try JSONDecoder().decode(CircleSources.self,from:JSONEncoder().encode(fields))
    }

    func circleImage(_ id:String, mine:Bool, full:Bool) async throws -> Data {
        guard syncAvailable, let scope = workspace?.scope else { return try await client.circleImage(id,mine:mine,full:full) }
        if mine { return try await repository.picture("/api/couples/photos/"+id+"?variant=thumbnail").bytes }
        let cache = repository.cache, thumb = Social.circles + "?image=" + id
        let path = thumb + (full ? "&full=1" : "")
        guard await cache.containsPicture(id,scope) else { throw Failure.missing }
        if !offline {
            do {
                let bytes = try await client.circleImage(id,mine:false,full:full)
                guard await cache.containsPicture(id,scope) else { throw Failure.missing }
                #if os(iOS)
                await cache.savePhoto(MediaFile(bytes:bytes,type:"image/webp"),path:path,scope:scope)
                #endif
                return bytes
            } catch Failure.offline { /* Fall back only on transport failure. */ }
        }
        #if os(iOS)
        if let file = await cache.photo(path,scope:scope) { return file.bytes }
        if full, let file = await cache.photo(thumb,scope:scope) { return file.bytes }
        #endif
        throw Failure.offline
    }
}
