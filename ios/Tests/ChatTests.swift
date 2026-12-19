import XCTest
@testable import TWOData
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Independent vaults over a shared synthetic space. The transport never forwards to URLSession.
private actor PairLab: Transport {
    let mock = MockServer(populated:true,chat:true,longChat:true)
    private var sessions = [String:String]()
    private var authors = [String:String]()
    private var tickets = [String:Fields]()
    private var posted = Set<String>()
    private var personal = Set<String>()
    private let pixel = Data(base64Encoded:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")!
    func image() -> MediaFile { MediaFile(bytes:pixel,type:"image/png") }
    private var lose = false
    private var revoked = false
    private(set) var batches = [Int]()
    private(set) var sends = 0
    private(set) var puts = 0
    private(set) var cancelled = 0
    private var delayed:String?
    private var held:CheckedContinuation<Void,Never>?
    func holdNext(_ method:String) { delayed = method }
    func resume() { held?.resume(); held = nil; delayed = nil }
    func waitForReply() async throws {
        for _ in 0..<500 {
            if held != nil { return }
            try await Task.sleep(nanoseconds:10_000_000)
        }
        resume()
        throw Failure.invalid
    }
    func loseReply() { lose = true }
    func revoke() { revoked = true }
    func clearBatches() { batches = [] }
    func cancel() {}
    func execute(_ request:URLRequest) async throws -> Reply {
        let path = request.url?.path ?? ""
        if request.url?.host == "s3.twcstorage.ru" {
            let id = request.url?.lastPathComponent ?? ""
            guard tickets[id] != nil, request.httpMethod == "POST",
                  request.value(forHTTPHeaderField:"Cookie") == nil,
                  request.value(forHTTPHeaderField:"Authorization") == nil,
                  request.httpBody?.range(of:pixel) != nil else { throw Failure.invalid }
            posted.insert(id)
            return Reply(status:204,data:Data())
        }
        let fields = (try? JSONDecoder().decode(Fields.self,from:request.httpBody ?? Data())) ?? [:]
        let method = request.httpMethod
        if path == Resource.login.path {
            let response = try await mock.execute(request)
            guard let cookie = response.cookie?.components(separatedBy:";").first,
                  let name = fields["email"]?.text.first else { throw Failure.invalid }
            sessions[cookie] = String(name)
            return response
        }
        guard let role = sessions[request.value(forHTTPHeaderField:"Cookie") ?? ""] else { throw Failure.unauthorized }
        func response(_ fields:Fields) throws -> Reply {
            Reply(status:200,data:try JSONEncoder().encode(fields))
        }
        if path == Resource.logout.path && method == "POST" {
            if let key = request.value(forHTTPHeaderField:"Cookie") { sessions[key] = nil }
            return try response(["success":.flag(true)])
        }
        let other = role == "C" || (revoked && role == "B")
        if path == Resource.me.path {
            return try response(["user":.object(["id":.s(role),"email":.s(role+"@example.invalid")]),"messagingEnabled":.flag(true)])
        }
        if path == Resource.mine.path {
            let ids = other ? ["C","D"] : ["A","B"]
            return try response(["members":.list(ids.map { .object(["user_id":.s($0),"role":$0 == ids.first ? "owner" : "member"]) }),
                                 "couple":.object(["id":other ? "other" : "pair","name":"Демо","role":role == ids.first ? "owner" : "member"])])
        }
        if other { return Reply(status:403,data:Data()) }
        if path == Resource.photos.path, method == "POST", role == "A", let id = fields["id"]?.text {
            switch fields["action"] {
            case "upload":
                guard UUID(uuidString:id) != nil, fields["contentType"] == "image/png" else { throw Failure.invalid }
                tickets[id] = fields
                return try response(["id":.s(id),"url":.s("https://s3.twcstorage.ru/fixture/"+id),
                                     "fields":.object(["key":.s(id)]),"maxBytes":.number(41943040),
                                     "visibility":fields["visibility"] ?? "private"])
            case "complete":
                guard let metadata = tickets.removeValue(forKey:id), posted.remove(id) != nil else { throw Failure.invalid }
                try await mock.insert(image(),target:.gallery(metadata),caption:fields["caption"]?.text ?? "",date:nil)
                if metadata["visibility"] != "shared" { personal.insert(id) }
                return try response(["success":.flag(true),"id":.s(id)])
            default: throw Failure.invalid
            }
        }
        if role == "B", path.hasPrefix(Resource.photos.path+"/"), personal.contains(request.url?.lastPathComponent ?? "") {
            return Reply(status:404,data:Data())
        }
        if role == "B", method == "GET", path == Resource.photos.path || path == Resource.albums.path {
            let result = try await mock.execute(request)
            var page = try JSONDecoder().decode(Fields.self,from:result.data)
            let key = path == Resource.photos.path ? "photos" : "albums"
            page[key] = .list((page[key]?.items ?? []).compactMap {
                var item = $0.fields
                guard item["visibility"] == "shared" else { return nil }
                item["isMine"] = .flag(false)
                return .object(item)
            })
            return try response(page)
        }
        guard path.hasPrefix("/api/messaging/") else { return try await mock.execute(request) }
        guard request.value(forHTTPHeaderField:"X-Two-Account") == role,
              request.value(forHTTPHeaderField:"Origin") == ServiceEnvironment.mock.origin else { throw Failure.blocked }
        if path.hasSuffix("/cards") {
            XCTAssertEqual(method,"POST")
            if let refs = fields["refs"] { batches.append(refs.items.count) }
        }
        if path.hasSuffix("/search") { XCTAssertEqual(method,"POST"); XCTAssertNotNil(fields["query"]); XCTAssertNil(request.url?.query) }
        if path.contains("/files/") && method == "PUT" {
            XCTAssertEqual(request.value(forHTTPHeaderField:"Content-Type"),"application/octet-stream")
            XCTAssertEqual(request.value(forHTTPHeaderField:"Content-Length"),String(request.httpBody?.count ?? 0))
            puts += 1
        }
        if path.hasSuffix("/cancel") { cancelled += 1 }
        var copy = request
        copy.setValue("me",forHTTPHeaderField:"X-Two-Account")
        let answer = try await mock.execute(copy)
        if path.hasSuffix("/messages") && method == "POST" {
            sends += 1
            let envelope = try JSONDecoder().decode(Fields.self,from:answer.data)
            if let id = envelope["data"]?.fields["message"]?.fields["id"]?.text { authors[id] = role }
            if lose { lose = false; throw URLError(.networkConnectionLost) }
        }
        if let delayed, method == delayed {
            self.delayed = nil
            await withCheckedContinuation { held = $0 }
        }
        if method == "GET" && answer.type == "application/json" {
            let raw = try JSONDecoder().decode(Fields.self,from:answer.data)
            var page = raw["data"]?.fields ?? [:]
            for key in ["messages","changes","pins"] {
                guard let list = page[key]?.items else { continue }
                page[key] = .list(list.map {
                    var item = $0.fields
                    let author = authors[item["id"]?.text ?? ""] ?? (item["mine"] == .flag(true) ? "A" : "B")
                    item["mine"] = .flag(author == role)
                    if author != role { item["clientMessageId"] = nil }
                    if var quote = item["quote"]?.fields, let prior = authors[quote["id"]?.text ?? ""] {
                        quote["mine"] = .flag(prior == role)
                        item["quote"] = .object(quote)
                    }
                    return .object(item)
                })
            }
            return try response(["version":.number(1),"data":.object(page)])
        }
        return answer
    }
}

final class ChatTests:XCTestCase {
    private func uuid() -> String { UUID().uuidString.lowercased() }
    private func client(_ lab:PairLab,_ name:String = "A",vault:MemoryVault = MemoryVault()) async throws -> ChatAPI {
        let client = Client(environment:.mock,transport:lab,vault:vault)
        _ = try await client.write(.login,body:Login(email:name+"@example.invalid",password:"test"),as:Acknowledged.self)
        let repo = Repository(client:client,cache:OfflineCache())
        return ChatAPI(repo:repo,scope:try await repo.attach().value.scope)
    }

    @MainActor func testFirstExchangeTwoSessionsShoppingReplyEventAndRevocation() async throws {
        let lab = PairLab()
        let a = try await client(lab), b = try await client(lab,"B")
        let owner = Store(repository:a.repo), partner = Store(repository:b.repo)
        await owner.restore()
        await partner.restore()
        XCTAssertTrue(owner.membership.owner)
        XCTAssertFalse(partner.membership.owner)
        XCTAssertEqual(a.scope.pair,b.scope.pair)
        XCTAssertNotEqual(a.scope.user,b.scope.user)
        XCTAssertEqual(Set(partner.membership.members.map(\.id)),["A","B"])
        let name = "52-" + uuid()
        try await a.repo.change(.shopping,fields:["name":.s(name)])
        let lists:NamedLists = try await b.repo.get(.shopping)
        let list = try XCTUnwrap(lists.lists.first { $0.name == name })
        for title in ["Булка","Сыр","Яблоки"] {
            var draft = ProductDraft(nil)
            draft.title = title
            try await a.repo.change(.entries,fields:draft.payload(list:list))
        }
        let chat = try await a.current()
        let ref = CardRef(.shopping,list.id)
        let sent = try await a.send(chat,Outgoing(clientID:uuid(),text:"",card:ref))
        let page = try await b.page(chat)
        let received = try XCTUnwrap(page.messages.last)
        XCTAssertEqual(received.id,sent.id)
        XCTAssertEqual(received.card,ref)
        let reply = try await b.send(chat,Outgoing(clientID:uuid(),text:"Хорошо",reply:received.id))
        let reloaded = try await a.page(chat)
        XCTAssertEqual(reloaded.messages.filter { $0.id == sent.id }.count,1)
        XCTAssertEqual(reloaded.messages.last?.replyId,sent.id)
        XCTAssertEqual(reloaded.messages.last?.id,reply.id)
        XCTAssertEqual(reloaded.messages.last?.mine,false)
        for (step,pair) in [(b,0),(a,1),(b,0)].enumerated() {
            let (reader,count) = pair
            let home:NamedLists = try await reader.repo.get(.shopping)
            let summary = try XCTUnwrap(home.onHome.first { $0.id == list.id })
            XCTAssertEqual(summary.itemCount,3)
            XCTAssertEqual(summary.purchasedCount,count)
            let rows = try await reader.repo.products(list).entries
            XCTAssertEqual(Set(rows.map(\.id)).count,3)
            XCTAssertEqual(rows.filter { $0.completedAt != nil }.count,count)
            let live = try await reader.resolve(chat,[ref])
            XCTAssertEqual(live[ref]?.info,"Куплено \(count) из 3")
            XCTAssertEqual(live[ref]?.target,.shoppingList(list.id))
            XCTAssertEqual(summary.name,name)
            if step < 2 {
                let item = try XCTUnwrap(rows.first { $0.title == "Сыр" })
                try await reader.repo.change(.entries,.patch,fields:ProductDraft(item).payload(list:list,toggle:true))
            }
        }

        let day = try XCTUnwrap(Dates.parse("2027-02-20"))
        var event:Fields = ["title":.s(name),"scope":"couple","visibility":"partner","allDay":.flag(false),
                            "startsAt":"2027-02-20T08:30:00.000Z","timeZone":"Europe/Moscow",
                            "recurrence":.object(["frequency":"none","interval":.number(1)])]
        try await b.repo.change(.events,fields:event)
        let first = try await a.repo.events(month:day).value.events
        let actual = try XCTUnwrap(first.first { $0.title == name })
        event["id"] = .s(actual.id)
        event["startsAt"] = "2027-02-20T10:00:00.000Z"
        try await a.repo.change(.events,.patch,fields:event)
        let updated = try await b.repo.events(month:day).value.events.filter { $0.id == actual.id }
        XCTAssertEqual(updated.map(\.occurrenceStart),["2027-02-20T10:00:00.000Z"])

        await b.repo.cache.remember(NavigationHistory(tab:.calendar,paths:[:],day:day),scope:b.scope)
        await b.repo.cache.consent(true)
        partner.draft.text = name
        await lab.holdNext("GET")
        let delayed = Task { try await b.page(chat) }
        try await lab.waitForReply()
        await lab.revoke()
        await partner.restore()
        await lab.resume()
        do { _ = try await delayed.value; XCTFail() } catch is CancellationError {}
        let previous = await b.repo.cache.history(scope:b.scope)
        let widgets = await b.repo.cache.widgetsAllowed()
        let media = await b.repo.mediaBytes
        XCTAssertNil(previous)
        XCTAssertFalse(widgets)
        XCTAssertEqual(media,0)
        XCTAssertTrue(partner.draft.text.isEmpty)
        do { _ = try await b.resolve(chat,[ref]); XCTFail() } catch Failure.unavailable {}
        try await partner.logout()
        let other = try await a.page(chat)
        XCTAssertEqual(other.messages.last?.id,reply.id)
        try await owner.logout()
        XCTAssertNil(owner.workspace)
    }

    func testShoppingBeforeCardAndReopenWithRetainedSession() async throws {
        let lab = PairLab()
        let vault = MemoryVault()
        let a = try await client(lab, vault:vault), b = try await client(lab, "B")
        let name = "Покупки " + uuid()
        try await a.repo.change(.shopping, fields:["name":.s(name)])
        let lists: NamedLists = try await a.repo.get(.shopping)
        let list = try XCTUnwrap(lists.lists.first { $0.name == name })
        for title in ["Чай", "Лимон", "Мёд"] {
            var draft = ProductDraft(nil)
            draft.title = title
            try await a.repo.change(.entries, fields:draft.payload(list:list))
        }
        let initial = try await a.repo.products(list).entries
        let ids = Set(initial.map(\.id))
        XCTAssertEqual(ids.count, 3)
        let itemID = try XCTUnwrap(initial.first { $0.title == "Лимон" }?.id)
        for (index, reader) in [b,a,b].enumerated() {
            let home: NamedLists = try await reader.repo.get(.shopping)
            XCTAssertEqual(home.lists.filter { $0.name == name }.map(\.id), [list.id])
            let summary = try XCTUnwrap(home.onHome.first { $0.id == list.id })
            XCTAssertEqual(summary.itemCount, 3)
            XCTAssertEqual(summary.purchasedCount, index == 1 ? 1 : 0)
            let rows = try await reader.repo.products(list).entries
            XCTAssertEqual(rows.count, 3)
            XCTAssertEqual(Set(rows.map(\.id)), ids)
            XCTAssertEqual(rows.filter { $0.completedAt != nil }.map(\.id), index == 1 ? [itemID] : [])
            if index < 2 {
                let item = try XCTUnwrap(rows.first { $0.id == itemID })
                try await reader.repo.change(.entries, .patch, fields:ProductDraft(item).payload(list:list,toggle:true))
            }
        }
        let chat = try await a.current()
        let ref = CardRef(.shopping, list.id)
        let sent = try await a.send(chat, Outgoing(clientID:uuid(),text:"",card:ref))
        let page = try await b.page(chat)
        let received = try XCTUnwrap(page.messages.first { $0.id == sent.id })
        XCTAssertEqual(received.card, ref)
        let card = try await b.resolve(chat,[ref])
        XCTAssertEqual(card[ref]?.target, .shoppingList(list.id))
        let reply = try await b.send(chat, Outgoing(clientID:uuid(),text:"Добавлю чай",reply:received.id))
        let rows = try await b.repo.products(list).entries
        var edit = ProductDraft(try XCTUnwrap(rows.first { $0.id == itemID }))
        edit.title = "Лайм"
        try await b.repo.change(.entries, .patch, fields:edit.payload(list:list))

        // Recreate the client, repository and cache. Retain only A's synthetic vault.
        await a.repo.suspend()
        let fresh = Client(environment:.mock, transport:lab, vault:vault)
        let repo = Repository(client:fresh, cache:OfflineCache())
        let restored = ChatAPI(repo:repo, scope:try await repo.attach().value.scope)
        XCTAssertEqual(restored.scope, a.scope)
        let reopened = try await restored.page(chat)
        XCTAssertEqual(reopened.messages.filter { $0.id == sent.id }.map(\.card), [ref])
        XCTAssertEqual(reopened.messages.filter { $0.id == reply.id }.map(\.replyId), [sent.id])
        let target = try await restored.resolve(chat,[ref])
        XCTAssertEqual(target[ref]?.target, .shoppingList(list.id))
        XCTAssertEqual(target[ref]?.info, "Куплено 0 из 3")
        let updated = try await restored.repo.products(list).entries
        XCTAssertEqual(updated.count, 3)
        XCTAssertEqual(Set(updated.map(\.id)), ids)
        XCTAssertEqual(updated.first { $0.id == itemID }?.title, "Лайм")
    }

    func testPartnerCannotReadPrivatePhotoBytesThumbnailMetadataOrCard() async throws {
        let lab = PairLab()
        let a = try await client(lab), b = try await client(lab,"B")
        let albums:AlbumList = try await b.repo.get(.albums)
        let album = try XCTUnwrap(albums.albums.first { $0.visibility == "shared" })
        let file = await lab.image()
        let tag = uuid()
        try await a.repo.client.image(file,target:.gallery(["visibility":"shared","confirmShare":.flag(true),
                                                            "albumId":.s(album.id)]),caption:tag)
        try await a.repo.client.image(file,target:.gallery(["visibility":"private"]),caption:tag)
        let ours:PhotoPage = try await a.repo.get(.photos,query:["q":tag])
        XCTAssertEqual(ours.photos.count,2)
        let secret = try XCTUnwrap(ours.photos.first { $0.visibility == "private" })
        let shared = try XCTUnwrap(ours.photos.first { $0.visibility == "shared" })
        for query in [["q":tag],["q":tag,"albumId":album.id]] {
            let visible:PhotoPage = try await b.repo.get(.photos,query:query)
            XCTAssertEqual(visible.photos.map(\.id),[shared.id])
            XCTAssertEqual(visible.photos.first?.isMine,false)
        }
        do { _ = try await b.repo.photo(id:secret.id); XCTFail() } catch Failure.missing {}
        let chat = try await b.current()
        let open = CardRef(.photo,shared.id), hidden = CardRef(.photo,secret.id)
        let live = try await b.resolve(chat,[open,hidden])
        XCTAssertEqual(live[open]?.preview,shared.url)
        XCTAssertNil(live[hidden])
        for variant in ["","?variant=thumbnail"] {
            let data = try await b.repo.picture(shared.url + variant)
            XCTAssertEqual(data.bytes,file.bytes)
            let personal = try await a.repo.picture(secret.url + variant)
            XCTAssertEqual(personal.bytes,file.bytes)
            do { _ = try await b.repo.picture(secret.url + variant); XCTFail() } catch Failure.missing {}
        }
        await lab.revoke()
        _ = try await b.repo.attach()
        let bytes = await b.repo.mediaBytes
        XCTAssertEqual(bytes,0)
        do { _ = try await b.repo.picture(shared.url); XCTFail() } catch Failure.blocked {}
    }

    func testTypingOnlyOnInputAndAtMostOncePerThreeSeconds() {
        var typing = ChatTyping()
        XCTAssertNil(typing.change(nonempty:false,now:0))
        XCTAssertEqual(typing.change(nonempty:true,now:1),true)
        XCTAssertNil(typing.change(nonempty:true,now:3.99))
        XCTAssertEqual(typing.change(nonempty:true,now:4),true)
        XCTAssertEqual(typing.change(nonempty:false,now:4.01),false)
        XCTAssertNil(typing.change(nonempty:false,now:4.1))
    }

    func testSessionChangeRejectsDelayedHistoryEvenIfTransportIgnoresCancel() async throws {
        let lab = PairLab()
        let b = try await client(lab,"B"), id = try await b.current()
        await lab.holdNext("GET")
        let delayed = Task { try await b.page(id) }
        try await lab.waitForReply()
        await lab.revoke()
        let next = try await b.repo.attach()
        XCTAssertNotEqual(next.value.scope,b.scope)
        await lab.resume()
        do { _ = try await delayed.value; XCTFail() } catch is CancellationError {}
        await b.repo.clear()
        do { _ = try await b.page(id); XCTFail() } catch Failure.unavailable {}
        let fresh = try await client(lab,"C")
        do { _ = try await fresh.page(id); XCTFail() } catch Failure.blocked {}
    }

    @MainActor func testTypingWhileSendingPreservesNextMessage() async throws {
        let lab = PairLab()
        let api = try await client(lab), id = try await api.current()
        let draft = ChatDraft()
        draft.text = "Привет"
        await lab.holdNext("POST")
        let delayed = Task { try await draft.submit(api,id) }
        try await lab.waitForReply()
        XCTAssertTrue(draft.text.isEmpty)
        XCTAssertTrue(draft.frozen)
        draft.text = "Как дела?"
        await lab.resume()
        let first = try await delayed.value
        XCTAssertEqual(first.text,"Привет")
        XCTAssertEqual(draft.text,"Как дела?")
        let second = try await draft.submit(api,id)
        XCTAssertEqual(second.text,"Как дела?")
        XCTAssertTrue(draft.text.isEmpty)
    }

    @MainActor func testDoubleTapAndCancelDuringUploadPreserveDraft() async throws {
        let lab = PairLab()
        let api = try await client(lab), id = try await api.current()
        let draft = ChatDraft()
        draft.text = "Отложить"
        try draft.add(.init(name:"plan.txt",data:Data("demo".utf8)))
        await lab.holdNext("PUT")
        let delayed = Task { try await draft.submit(api,id) }
        try await lab.waitForReply()
        do { _ = try await draft.submit(api,id); XCTFail() } catch Failure.busy {}
        delayed.cancel()
        await lab.resume()
        do { _ = try await delayed.value; XCTFail() } catch is CancellationError {}
        let sent = await lab.sends, cancelled = await lab.cancelled
        XCTAssertEqual(sent,0); XCTAssertEqual(cancelled,1)
        XCTAssertEqual(draft.files.count,1); XCTAssertEqual(draft.text,"Отложить")
        XCTAssertFalse(draft.frozen)
        _ = try await draft.submit(api,id)
        let count = await lab.sends
        XCTAssertEqual(count,1)
    }

    func testTextAndRichBoundaries() throws {
        for unit in ["а","😀"] {
            let max = String(repeating:unit,count:8000)
            XCTAssertTrue(ChatRules.valid(max))
            XCTAssertFalse(ChatRules.valid(max+unit))
        }
        XCTAssertFalse(ChatRules.valid(String(repeating:"👩‍💻",count:2667)))
        XCTAssertFalse(ChatRules.valid("\0")); XCTAssertFalse(ChatRules.valid("  "))
        XCTAssertTrue(ChatRules.valid("",files:true))
        XCTAssertFalse(ChatRules.valid(String(repeating:"😀",count:8000),card:CardRef(.note,uuid())))
        let m = ChatRules.mib
        try ChatRules.check([8*m],duration:600)
        try ChatRules.check([8*m,8*m,8*m,8*m],used:480*m)
        try ChatRules.check(Array(repeating:1,count:10))
        XCTAssertThrowsError(try ChatRules.check([8*m+1]))
        XCTAssertThrowsError(try ChatRules.check([8*m,8*m,8*m,8*m,1]))
        XCTAssertThrowsError(try ChatRules.check([1],used:512*m))
        XCTAssertThrowsError(try ChatRules.check([1],duration:600.01))
        XCTAssertThrowsError(try ChatRules.check(Array(repeating:1,count:11)))
        for ext in ChatRules.types.keys { XCTAssertNotNil(try ChatRules.mime("Пример."+ext)) }
        for file in ["../bad.txt","bad.html","bad.exe","bad.pdf/1.txt"] { XCTAssertThrowsError(try ChatRules.mime(file)) }
        XCTAssertThrowsError(try Outgoing(clientID:uuid(),text:"x",files:[uuid()],card:CardRef(.goal,uuid())).body())
    }

    func testUnknownAndIncomplete() throws {
        var row:Fields = ["id":"x","seq":"2","mine":.flag(false),"version":.number(1),"createdAt":"day",
                          "text":"private","files":.list([]),"card":.object(["v":.number(1),"type":"future","id":.s(uuid())])]
        func decode() throws -> ChatMessage {
            try JSONDecoder().decode(ChatMessage.self,from:JSONEncoder().encode(row))
        }
        XCTAssertTrue(try decode().unknown)
        XCTAssertEqual(try decode().text,"")
        row["card"] = nil; row["files"] = nil
        XCTAssertTrue(try decode().unknown)
        row["deleted"] = .flag(true)
        XCTAssertEqual(try decode().text,"")
        row["seq"] = nil
        XCTAssertThrowsError(try decode())
        let bad = LiveCard(ref:CardRef(.link,uuid()),title:"",info:"",url:"javascript:alert(1)",image:"https://example.invalid/")
        XCTAssertNil(bad.external); XCTAssertNil(bad.preview)
        XCTAssertFalse(CardRef(.task,uuid(),anchor:"2026-01-01").valid)
    }

    func testInstantHistoryAndRevocation() async throws {
        let api = try await client(PairLab())
        let id = try await api.current()
        _ = try await api.list()
        var history = ChatHistory()
        try history.apply(try await api.page(id))
        let cache = api.repo.cache
        await cache.saveRoom(history,scope:api.scope)
        let local = await cache.history(id,scope:api.scope)
        XCTAssertEqual(local?.rows,history.rows)
        XCTAssertEqual(local?.page?.cursor,history.page?.cursor)
        let wrong = await cache.history(id,scope:Scope(user:"other",pair:api.scope.pair))
        XCTAssertNil(wrong)
        await cache.saveChats(ChatList(items:[],state:"none"),scope:api.scope)
        let revoked = await cache.history(id,scope:api.scope)
        XCTAssertNil(revoked)
        _ = try await api.list()
        await cache.saveRoom(history,scope:api.scope)
        await api.repo.clear()
        let reset = await cache.chats(api.scope)
        XCTAssertNil(reset)
    }

    func testHistoryAndActions() async throws {
        let lab = PairLab()
        let api = try await client(lab), id = try await api.current()
        var history = ChatHistory()
        let page = try await api.page(id)
        try history.apply(page)
        while history.hasOlder {
            let seq = try XCTUnwrap(history.rows.first?.seq)
            try history.apply(try await api.page(id,before:seq),older:true)
        }
        XCTAssertEqual(history.rows.map(\.number),(1...85).map(Int64.init))
        let peer = history.rows[0], mine = history.rows[1]
        do { try await api.action(id,peer,"edit",value:"test"); XCTFail() } catch Failure.blocked {}
        do { try await api.action(id,peer,"delete"); XCTFail() } catch Failure.blocked {}
        try await api.action(id,mine,"edit",value:"Изменено")
        try await api.action(id,peer,"reaction",value:"💚")
        for item in history.rows.prefix(10) { try await api.action(id,item,"pin") }
        do { try await api.action(id,history.rows[10],"pin"); XCTFail() } catch Failure.input {}
        let delta = try await api.page(id,after:page)
        try history.apply(delta); try history.apply(delta)
        XCTAssertEqual(history.rows.count,85)
        XCTAssertEqual(history.pins.count,10)
        XCTAssertEqual(history.rows[0].reactions.first?.symbol,"💚")
        XCTAssertEqual(history.rows[1].text,"Изменено")
        try await api.action(id,peer,"reaction")
        try await api.action(id,peer,"unpin")
        try await api.action(id,history.rows[1],"delete")
        let message = try await api.send(id,Outgoing(clientID:uuid(),text:"Вместе",reply:peer.id))
        XCTAssertEqual(message.quote?.id,peer.id)
        try await api.action(id,peer,"hide")
        try history.apply(try await api.page(id,after:delta))
        XCTAssertNil(history.rows.last?.quote)
        XCTAssertEqual(history.pins.count,8)
        XCTAssertTrue(history.rows[0].reactions.isEmpty)
        XCTAssertTrue(history.rows[1].deleted)
        var cursor:String?, matches = [ChatMessage]()
        repeat {
            let result = try await api.search(id,query:"выходные",before:cursor)
            cursor = result.before; matches += result.items
        } while cursor != nil
        XCTAssertEqual(Set(matches.map(\.id)).count,83)
        try await api.acknowledge(id,through:message.seq,read:false)
        try await api.acknowledge(id,through:message.seq,read:true)
        let unread = try await api.unread()
        XCTAssertEqual(unread,0)
        try await api.typing(id,active:true)
        try await api.settings(id,archived:false,mute:true,hours:8)
        await lab.mock.archiveChat()
        let list = try await api.list()
        XCTAssertNil(list.target(id:id,hint:nil))
        do { _ = try await api.send(id,Outgoing(clientID:uuid(),text:"x")); XCTFail() } catch ChatFault.archived {}
        try await api.settings(id,archived:true,mute:false)
        let hidden = try await api.list()
        XCTAssertTrue(hidden.items.isEmpty)
    }

    @MainActor func testAmbiguousSendReconcilesAndFileOrder() async throws {
        let lab = PairLab()
        let api = try await client(lab), id = try await api.current()
        let draft = ChatDraft()
        draft.text = "Прогулка"
        let files = ["Маршрут.txt","Речь.m4a","Парк.jpg","План.pdf","Клип.mp4"]
        for name in files { try draft.add(ChatAttachment(name:name,data:Data(name.utf8))) }
        await lab.loseReply()
        do { _ = try await draft.submit(api,id); XCTFail() } catch Failure.offline {}
        XCTAssertTrue(draft.frozen)
        draft.text = "Следующее"
        let confirmed = try await draft.submit(api,id)
        XCTAssertEqual(draft.text,"Следующее")
        XCTAssertFalse(draft.frozen)
        XCTAssertEqual(confirmed.files.map(\.name),files)
        for file in confirmed.files {
            let value = try await api.download(id,file)
            XCTAssertEqual(value,Data(file.name.utf8))
        }
        let puts = await lab.puts, sends = await lab.sends
        XCTAssertEqual(puts,files.count)
        XCTAssertEqual(sends,1)
        let key = try await api.upload(id,client:uuid(),name:"Тест.txt",bytes:Data([1]))
        try await api.cancel(id,key)
        let cancelled = await lab.cancelled
        XCTAssertEqual(cancelled,1)
    }

    func testSharedListTwoSessionsAndForeignAccount() async throws {
        let lab = PairLab()
        let a = try await client(lab), b = try await client(lab,"B"), c = try await client(lab,"C")
        let id = try await a.current()
        XCTAssertNotEqual(a.scope,b.scope); XCTAssertEqual(a.scope.pair,b.scope.pair); XCTAssertNotEqual(a.scope.pair,c.scope.pair)
        let lists:NamedLists = try await b.repo.get(.shopping)
        let list = try XCTUnwrap(lists.lists.first { $0.id == MockConversation.listID })
        let ref = CardRef(.shopping,list.id)
        let sent = try await a.send(id,Outgoing(clientID:uuid(),text:"",card:ref))
        let received = try await b.page(id)
        XCTAssertEqual(received.messages.last?.id,sent.id)
        XCTAssertEqual(received.messages.last?.mine,false)
        XCTAssertNil(received.messages.last?.clientMessageId)
        for (writer,reader,n) in [(b,a,1),(a,b,0)] {
            let entries = try await writer.repo.products(list)
            let product = try XCTUnwrap(entries.entries.first { $0.title == "Хлеб" })
            try await writer.repo.change(.entries,.patch,fields:ProductDraft(product).payload(list:list,toggle:true))
            let progress = try await reader.resolve(id,[ref])
            XCTAssertEqual(progress[ref]?.info,"Куплено \(n) из 3")
            let home:NamedLists = try await reader.repo.get(.shopping)
            XCTAssertEqual(home.lists.first { $0.id == list.id }?.purchasedCount,n)
        }
        let rows = try await a.repo.products(list).entries
        async let left:Void = a.repo.change(.entries,.patch,fields:ProductDraft(rows[0]).payload(list:list,toggle:true))
        async let right:Void = b.repo.change(.entries,.patch,fields:ProductDraft(rows[1]).payload(list:list,toggle:true))
        _ = try await (left,right)
        let progress = try await a.resolve(id,[ref])
        XCTAssertEqual(progress[ref]?.info,"Куплено 2 из 3")
        do { _ = try await c.page(id); XCTFail() } catch Failure.blocked {}
        await lab.revoke()
        do { _ = try await b.resolve(id,[ref]); XCTFail() } catch Failure.blocked {}
        let next = try await b.repo.attach()
        XCTAssertNotEqual(next.value.scope,b.scope)
        do { _ = try await b.page(id); XCTFail() } catch Failure.unavailable {}
    }

    @MainActor func testEveryCardBothEntrypointsAndRevocation() async throws {
        let lab = PairLab()
        let api = try await client(lab), id = try await api.current()
        for kind in CardKind.allCases {
            let key:String
            switch kind {
            case .shopping:key = Resource.shopping.rawValue
            case .event:key = "events"
            case .wish:key = "items"
            case .photo:key = "photos"
            case .album:key = "albums"
            case .trip:key = "trips"
            case .expense:key = "expense"
            default:key = "entries"
            }
            let original = "2026-12-16T19:00:00.000Z"
            let ref = CardRef(kind,uuid(),anchor:kind == .event ? original : nil)
            var row:Fields = ["id":.s(ref.id),"title":"Каникулы","kind":"collection",
                              "collectionCategory":.s(kind == .collection ? "custom" : kind.rawValue),
                              "visibility":(kind == .photo || kind == .album) ? "shared" : "partner",
                              "startsAt":"2026-12-17T19:00:00.000Z","seriesOccurrenceStart":.s(original),
                              "url":.s(kind == .photo ? "/api/couples/photos/"+ref.id : "https://example.invalid/")]
            var hidden = row
            hidden["visibility"] = "private"; hidden["id"] = .s(uuid())
            await lab.mock.fixture(key,rows:[row,hidden])
            let options = try await api.pick(id,category:kind,query:"Каникулы")
            XCTAssertEqual(options.first?.ref,ref)
            if [.event,.photo,.wish,.album].contains(kind) { XCTAssertEqual(options.count,1) }
            let chosen = try XCTUnwrap(options.first)
            let draft = ChatDraft()
            draft.text = "Когда?"
            let a = try await draft.submit(api,id,card:ref)
            let b = try await draft.submit(api,id,card:chosen.ref)
            XCTAssertNotEqual(a.id,b.id); XCTAssertEqual(b.card,ref)
            let encoded = try Outgoing(clientID:uuid(),text:"Когда?",card:ref).body()
            XCTAssertEqual(encoded["card"],.object(ref.fields))
            XCTAssertNil(encoded["url"]); XCTAssertNil(encoded["title"])
            row["title"] = "После правки"
            await lab.mock.fixture(key,rows:[row])
            let after = try await api.resolve(id,[ref,ref])
            XCTAssertEqual(after.count,1); XCTAssertEqual(after[ref]?.title,"После правки")
            let target = try XCTUnwrap(after[ref]?.target)
            var stack:[Destination] = [.chats(id,nil),target]
            if kind == .event { XCTAssertEqual(target,.sharedEvent(ref.id,"2026-12-17T19:00:00.000Z",original)) }
            if kind == .task {
                try await api.complete(id,task:ref)
                let updated = try await api.resolve(id,[ref]); XCTAssertEqual(updated[ref]?.done,true)
            }
            if kind == .photo { XCTAssertNotNil(after[ref]?.preview) }
            if kind == .link || kind == .place { XCTAssertNotNil(after[ref]?.external) }
            _ = stack.popLast()
            XCTAssertEqual(stack.last,.chats(id,nil))
            var history = ChatHistory()
            try history.apply(try await api.page(id))
            while history.moreForward { try history.apply(try await api.page(id,after:history.page)) }
            XCTAssertEqual(history.rows.suffix(2).map(\.id),[a.id,b.id])
            await lab.mock.fixture(key,rows:[])
            let gone = try await api.resolve(id,[ref])
            XCTAssertNil(gone[ref])
            do { _ = try await draft.submit(api,id,card:ref); XCTFail() } catch Failure.missing {}
        }
    }

    func testReleaseCardPresentations() throws {
        // Synthetic results of present() at 09b72dd, fixed clock 2026-12-15 12:00 UTC.
        // Includes a moved occurrence, both media labels, a legacy entry, and two later states.
        let json = #"""
        {"version":1,"data":{"items":[
        {"ref":{"v":1,"type":"event","id":"39d3eb86-f111-471d-8a8b-000000000001","anchor":"2026-12-16T19:00:00.000Z"},"title":"Перенос","info":"17.12.2026, 22:00 · Москва · UTC+03:00 · Свидание · Предстоит","date":"2026-12-17T19:00:00.000Z","done":false},
        {"ref":{"v":1,"type":"task","id":"39d3eb86-f111-471d-8a8b-000000000002"},"title":"task","info":"17.12.2026 · Вместе · Высокий приоритет · Выполнено","done":true},
        {"ref":{"v":1,"type":"wish","id":"39d3eb86-f111-471d-8a8b-000000000003"},"title":"wish","info":"77,10\u00a0₽ · В планах","done":false,"image":"/api/profile/wishlist/image?itemId=39d3eb86-f111-471d-8a8b-000000000003"},
        {"ref":{"v":1,"type":"trip","id":"39d3eb86-f111-471d-8a8b-000000000004"},"title":"trip","info":"Выборг · 16.12.2026 — 17.12.2026 · В архиве","done":false},
        {"ref":{"v":1,"type":"photo","id":"39d3eb86-f111-471d-8a8b-000000000005"},"title":"photo","info":"16.12.2026","done":false,"image":"/api/couples/photos/39d3eb86-f111-471d-8a8b-000000000005?variant=thumbnail"},
        {"ref":{"v":1,"type":"album","id":"39d3eb86-f111-471d-8a8b-000000000006"},"title":"album","info":"16.12.2026 · 17.12.2026","done":false,"image":"/api/couples/photos/39d3eb86-f111-471d-8a8b-000000000005?variant=thumbnail"},
        {"ref":{"v":1,"type":"place","id":"39d3eb86-f111-471d-8a8b-000000000007"},"title":"place","info":"Парк","done":false,"url":"https://example.invalid/park","image":"/api/couples/photos/39d3eb86-f111-471d-8a8b-000000000005"},
        {"ref":{"v":1,"type":"recipe","id":"39d3eb86-f111-471d-8a8b-000000000008"},"title":"recipe","info":"20 мин · Порций: 3","done":false,"image":"/api/couples/photos/39d3eb86-f111-471d-8a8b-000000000005"},
        {"ref":{"v":1,"type":"shopping","id":"39d3eb86-f111-471d-8a8b-000000000009"},"title":"shopping","info":"Куплено 1 из 3","done":false},
        {"ref":{"v":1,"type":"expense","id":"39d3eb86-f111-471d-8a8b-000000000010"},"title":"expense","info":"100,01\u00a0₽ · 16.12.2026 · Долей: 2","done":false},
        {"ref":{"v":1,"type":"goal","id":"39d3eb86-f111-471d-8a8b-000000000011"},"title":"goal","info":"71%","done":false},
        {"ref":{"v":1,"type":"habit","id":"39d3eb86-f111-471d-8a8b-000000000012"},"title":"habit","info":"Отметок: 8","done":false},
        {"ref":{"v":1,"type":"note","id":"39d3eb86-f111-471d-8a8b-000000000013"},"title":"note","info":"ТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекстТекст","done":false},
        {"ref":{"v":1,"type":"link","id":"39d3eb86-f111-471d-8a8b-000000000014"},"title":"link","info":"https://example.invalid/","done":false,"url":"https://example.invalid/"},
        {"ref":{"v":1,"type":"media","id":"39d3eb86-f111-471d-8a8b-000000000015"},"title":"Книга","info":"В планах","done":false},
        {"ref":{"v":1,"type":"media","id":"39d3eb86-f111-471d-8a8b-000000000016"},"title":"Фильм","info":"В процессе","done":false},
        {"ref":{"v":1,"type":"media","id":"39d3eb86-f111-471d-8a8b-000000000017"},"title":"Без типа","info":"В коллекции","done":false},
        {"ref":{"v":1,"type":"collection","id":"39d3eb86-f111-471d-8a8b-000000000018"},"title":"collection","info":"Выходные","done":false},
        {"ref":{"v":1,"type":"media","id":"39d3eb86-f111-471d-8a8b-000000000015"},"title":"Книга","info":"Завершено","done":false},
        {"ref":{"v":1,"type":"trip","id":"39d3eb86-f111-471d-8a8b-000000000004"},"title":"trip","info":"Выборг · 16.12.2026 — 17.12.2026 · Запланировано","done":false}
        ]}}
        """#
        let batch = try JSONDecoder().decode(ChatAPI.Envelope<ChatAPI.Cards>.self,from:Data(json.utf8))
        XCTAssertEqual(batch.version,1)
        let cards = try batch.data.items.map { try XCTUnwrap($0) }
        XCTAssertEqual(cards.count,20)
        XCTAssertEqual(Set(cards.compactMap { $0.ref.kind }),Set(CardKind.allCases))
        for card in cards {
            XCTAssertTrue(card.ref.valid)
            XCTAssertNotNil(card.target)
            if let image = card.image { XCTAssertEqual(card.preview,image) }
            if let url = card.url { XCTAssertEqual(card.external?.absoluteString,url) }
        }
        XCTAssertEqual(cards[0].target,.sharedEvent(cards[0].ref.id,"2026-12-17T19:00:00.000Z","2026-12-16T19:00:00.000Z"))
        XCTAssertTrue(cards[0].info.contains("UTC+03:00"))
        XCTAssertEqual(cards[1].done,true)
        XCTAssertEqual(cards[3].ref,cards[19].ref)
        XCTAssertTrue(cards[3].info.hasSuffix("В архиве"))
        XCTAssertNotEqual(cards[3].info,cards[19].info)
        XCTAssertEqual(cards[8].info,"Куплено 1 из 3")
        XCTAssertTrue(cards[9].info.contains("100,01"))
        XCTAssertEqual(cards[10].info,"71%")
        XCTAssertEqual(cards[11].info,"Отметок: 8")
        XCTAssertEqual(cards[12].info.unicodeScalars.count,110)
        XCTAssertEqual(cards[14].ref,cards[18].ref)
        XCTAssertEqual(cards[14...16].map(\.title),["Книга","Фильм","Без типа"])
        XCTAssertEqual(cards[14...16].map(\.info),["В планах","В процессе","В коллекции"])
        XCTAssertEqual(cards[18].info,"Завершено")
    }

    func testCardBatches() async throws {
        let lab = PairLab()
        let api = try await client(lab), id = try await api.current()
        let refs = (0..<41).map { _ in CardRef(.note,uuid()) }
        await lab.mock.fixture("entries",rows:refs.dropLast().map { ["id":.s($0.id),"title":"Заметка","kind":"note"] })
        for (n,expected) in [(0,[Int]()),(1,[1]),(40,[40]),(41,[40,1])] {
            await lab.clearBatches()
            let group = Array(refs.prefix(n))
            let result = try await api.resolve(id,group+group)
            let archived = try await api.resolve(id,group,archived:true)
            XCTAssertTrue(archived.isEmpty)
            let counts = await lab.batches
            XCTAssertEqual(counts,expected)
            XCTAssertEqual(result.count,min(40,n))
        }
    }

    @MainActor func testBackgroundRouteWaitsForMembershipAndIsConsumedOnce() async throws {
        let lab = PairLab()
        let api = try await client(lab,"B")
        let store = Store(repository:api.repo)
        await store.restore()
        let target = try XCTUnwrap(Incoming.push("/space?tab=chats",environment:.mock))
        store.suspendRoutes()
        store.receive(target)
        XCTAssertNil(store.nextRoute())
        await store.background()
        XCTAssertNil(store.nextRoute())
        await store.restore()
        XCTAssertEqual(store.nextRoute()?.destination,.chats(nil,nil))
        XCTAssertNil(store.nextRoute())
        await store.background()
        store.receive(target)
        await lab.revoke()
        await store.restore()
        XCTAssertNil(store.pendingSpace)
        XCTAssertNil(store.nextRoute())
    }

    @MainActor func testDevicePolicyMessageFlagsAndDeferredChat() async throws {
        XCTAssertTrue(NoticePermission.undecided.banner(dismissed:false))
        XCTAssertFalse(NoticePermission.disabled.mayRequest)
        XCTAssertTrue(NoticePermission.disabled.banner(dismissed:false))
        XCTAssertFalse(NoticePermission.disabled.banner(dismissed:true))
        XCTAssertFalse(NoticePermission.unknown.mayTest)
        XCTAssertTrue(NoticePermission.quiet.mayTest)
        XCTAssertFalse(NoticePermission.allowed.banner(dismissed:false))
        let lab = PairLab()
        let api = try await client(lab)
        let store = Store(repository:api.repo)
        let target = try XCTUnwrap(Incoming.push("/space?tab=chats",environment:.mock))
        store.receive(target)
        XCTAssertNil(store.nextRoute())
        await store.restore()
        let key = UUID()
        store.editors.insert(key)
        XCTAssertNil(store.nextRoute())
        store.editors.remove(key)
        XCTAssertEqual(store.nextRoute()?.destination,.chats(nil,nil))
        XCTAssertNil(store.nextRoute())
        let value = MessagePrefs(enabled:false,sounds:true)
        try await store.change(.notices,.post,value.payload)
        let result:InboxReply = try await api.repo.get(.notices)
        XCTAssertEqual(result.messages,value)
        store.draft.text = "Черновик"
        try store.draft.add(ChatAttachment(name:"Идея.txt",data:Data([1])))
        await store.background()
        await store.restore()
        XCTAssertEqual(store.draft.files.count,1)
        store.receive(target)
        await store.forget()
        XCTAssertNil(store.chat)
        XCTAssertTrue(store.draft.files.isEmpty && store.draft.text.isEmpty)
        XCTAssertNil(store.pendingSpace)
    }
}
