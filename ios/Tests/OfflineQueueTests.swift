import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TWOData

private actor OfflineService: Transport {
    let list = UUID().uuidString.lowercased()
    let record = UUID().uuidString.lowercased()
    let room = UUID().uuidString.lowercased()
    var member = String(repeating:"a",count:64)
    var down = false
    var lost = false
    var conflict = false
    var writes = [Fields]()
    var messages = [String]()
    var uploads = [String]()
    func cancel() {}
    func network(_ offline:Bool, drop:Bool = false, reject:Bool = false) {
        down = offline
        lost = drop
        conflict = reject
    }
    func rotate() { member = String(repeating:"b",count:64) }
    func execute(_ request:URLRequest) throws -> Reply {
        if down { throw URLError(.notConnectedToInternet) }
        func json(_ data:Fields) throws -> Reply { Reply(status:200,data:try JSONEncoder().encode(data)) }
        let path = try XCTUnwrap(request.url?.path)
        let identity:Fields = ["scope":"user:pair","membership":.s(member),"supported":.flag(true),
                               "members":.list([.object(["user_id":"user","role":"owner"])])]
        if path == Resource.me.path {
            return try json(["user":.object(["id":"user","email":"a@example.invalid"]),"messagingEnabled":.flag(true)])
        }
        if path == Resource.mine.path {
            return try json(["members":identity["members"]!,"couple":.object(["id":"pair","name":"TWO","role":"owner"])])
        }
        if path == Social.contacts {
            var response:Fields = ["account":"user","profile":.null,"contacts":.list([]),"blocked":.list([]),
                                   "canPair":.flag(false),"hasLink":.flag(false)]
            if let data = request.httpBody {
                let body = try JSONDecoder().decode(Fields.self,from:data)
                writes.append(body)
                guard request.value(forHTTPHeaderField:"X-Two-Operation") == body["request"]?.text,
                      request.value(forHTTPHeaderField:"X-Two-Membership") == member else { throw Failure.invalid }
                if lost { lost = false; throw URLError(.networkConnectionLost) }
                response["profile"] = body["profile"]
                response["confirmed"] = body["request"]
            }
            return try json(response)
        }
        if path == "/api/offline" && request.httpMethod == "GET" && request.url?.query == nil {
            return try json(identity)
        }
        if path == Resource.shopping.path {
            if request.httpMethod == "GET" { return try json(["lists":.list([])]) }
            XCTAssertEqual(request.value(forHTTPHeaderField:"X-Two-Shopping"),"user:pair")
            writes.append(try JSONDecoder().decode(Fields.self,from:XCTUnwrap(request.httpBody)))
            return try json(identity)
        }
        if path.hasSuffix("/messages") {
            XCTAssertEqual(request.value(forHTTPHeaderField:"X-Two-Account"),"user")
            XCTAssertTrue(path.contains(room))
            let data = try JSONDecoder().decode(Fields.self,from:XCTUnwrap(request.httpBody))
            let clientID = try XCTUnwrap(data["clientMessageId"]?.text)
            messages.append(clientID)
            let message: Fields = ["clientMessageId":.s(clientID),"mine":.flag(true),"id":.s(record),
                "version":.number(1),"seq":"1","text":"Тест","files":.list([]),"createdAt":"2026-01-01"]
            return try json(["version":.number(1),"data":.object(["message":.object(message)])])
        }
        XCTAssertEqual(request.value(forHTTPHeaderField:"X-Two-Scope"),"user:pair")
        XCTAssertEqual(request.value(forHTTPHeaderField:"X-Two-Membership"),member)
        if path.hasSuffix("/attachments") || path == Resource.photos.path {
            let operation = try XCTUnwrap(request.value(forHTTPHeaderField:"X-Two-Operation"))
            uploads.append(operation)
            return try json(["id":.s(operation),"version":"1","alreadyCompleted":.flag(true)])
        }
        XCTAssertEqual(path,"/api/offline")
        if request.httpMethod == "GET" {
            var page = identity
            page["payload"] = .object(["entries":.list([])])
            page["versions"] = .object([record:"base"])
            return try json(page)
        }
        let data = try JSONDecoder().decode(Fields.self,from:XCTUnwrap(request.httpBody))
        writes.append(data)
        if lost { lost = false; throw URLError(.networkConnectionLost) }
        if conflict { return Reply(status:409,data:Data()) }
        return try json(["id":.s(record),"version":"v2"])
    }
}

final class OfflineQueueTests: XCTestCase {
    @MainActor private func ready(_ server:OfflineService) async -> Store {
        let vault = MemoryVault()
        await vault.write(Credentials(value:String(repeating:"d",count:64),expires:Date().addingTimeInterval(3600)))
        let client = Client(environment:.production,transport:server,vault:vault)
        let store = Store(repository:Repository(client:client,cache:OfflineCache()))
        await store.restore()
        XCTAssertTrue(store.syncAvailable)
        return store
    }

    @MainActor func testSocialOfflineAndLostReply() async throws {
        let server = OfflineService()
        let store = await ready(server)
        _ = try await store.contacts(nil)
        await server.network(true)
        await store.restore()
        let profile = ContactSettings(name:"Лена")
        let update = try await store.contacts(ContactCommand(action:"save",profile:profile,account:"user"))
        XCTAssertEqual(update.profile,profile)
        XCTAssertTrue(store.socialPending)
        await server.network(false,drop:true)
        await store.restore()
        await store.restore()
        let writes = await server.writes
        XCTAssertEqual(writes.count,2)
        XCTAssertEqual(writes.first,writes.last)
        XCTAssertFalse(store.socialPending)
    }

    func testOfflineCircleAndDependentNote() throws {
        let key = UUID().uuidString.lowercased()
        let space = SyncSpace(scope:"user:pair",membership:String(repeating:"a",count:64))
        let create = PendingWrite(space:space,key:key,path:Social.circles,method:"POST",
            body:["action":"create","kind":"trip","title":"Алтай"],target:key)
        var post = PendingWrite(space:space,key:"item",path:Social.circles,method:"POST",
            body:["action":"post","type":"item","room":.s(key),"body":"Чай"],target:"item")
        let result = Social.board(["account":"user","rooms":.list([])],detail:nil,selected:key,queue:[create,post],sources:[:])
        let board = try JSONDecoder().decode(CircleBoard.self,from:JSONEncoder().encode(result))
        XCTAssertEqual(board.selected?.title,"Алтай")
        XCTAssertEqual(board.detail?.notes.first?.text,"Чай")
        post.replace(key,with:"room",version:nil)
        XCTAssertEqual(post.body["room"],"room")
    }

    @MainActor func testShoppingSurvivesDisconnectLostResponseAndRemapsDependentEdit() async throws {
        let server = OfflineService()
        let store = await ready(server)
        let list = NamedList(id:server.list,name:"Дом")
        _ = try await store.repository.products(list)
        await server.network(true)
        await store.restore()
        XCTAssertTrue(store.offline)
        var product = ProductDraft(nil)
        product.title = "Хлеб"
        try await store.change(.entries,.post,product.payload(list:list))
        let page = try await store.repository.products(list)
        let row = try XCTUnwrap(page.entries.first)
        XCTAssertEqual(row.title,"Хлеб")
        try await store.change(.entries,.patch,ProductDraft(row).payload(list:list,toggle:true))
        let edited = try await store.repository.products(list)
        XCTAssertEqual(edited.entries.first?.finished,true)
        await server.network(false,drop:true)
        await store.restore()
        XCTAssertEqual(store.queued.count,2)
        await store.restore()
        let writes = await server.writes
        XCTAssertEqual(writes.count,3)
        guard writes.count == 3 else { return }
        XCTAssertEqual(writes[0],writes[1])
        XCTAssertEqual(writes[2]["body"]?.fields["id"],.s(server.record))
        XCTAssertEqual(writes[2]["version"],"v2")
        XCTAssertTrue(store.queued.isEmpty)
    }

    @MainActor func testConflictStopsWithoutOverwriteAndAllowsDiscard() async throws {
        let server = OfflineService()
        let store = await ready(server)
        _ = try await store.repository.get(.entries,as:EntryList.self)
        await server.network(false,reject:true)
        try await store.remove(.entries,id:server.record)
        XCTAssertNotNil(store.syncIssue)
        let writes = await server.writes
        XCTAssertEqual(writes.first?["version"],"base")
        try await store.discardPending(XCTUnwrap(store.queued.first))
        XCTAssertTrue(store.queued.isEmpty)
        XCTAssertNil(store.syncIssue)
    }

    @MainActor func testRejoinedPairCannotReceiveAnOldMessage() async throws {
        let server = OfflineService()
        let store = await ready(server)
        store.offline = true
        store.draft.text = "Тест"
        try await store.draft.enqueue(store,room:server.room,scope:XCTUnwrap(store.workspace?.scope))
        XCTAssertEqual(store.queued.count,1)
        await server.rotate()
        await store.restore()
        XCTAssertTrue(store.queued.isEmpty)
        let sent = await server.messages
        XCTAssertTrue(sent.isEmpty)
    }

    @MainActor func testFilesAndChatUseStableIDsAndReleaseOnlyAfterAck() async throws {
        let server = OfflineService()
        let store = await ready(server)
        store.offline = true
        let photo = MediaFile(bytes:Data([1]),type:"image/jpeg")
        let pdf = MediaFile(bytes:Data("%PDF-1".utf8),type:"application/pdf")
        try await store.submit(path:Resource.photos.path,method:.post,body:["visibility":"shared"],uploads:[("a.jpeg",photo)])
        try await store.uploadDocument(pdf,booking:server.record)
        store.draft.text = "Тест"
        try await store.draft.enqueue(store,room:server.room,scope:XCTUnwrap(store.workspace?.scope))
        let ids = store.queued.map(\.key)
        XCTAssertEqual(ids.count,3)
        let local = try await store.repository.picture(PendingWrite.documents + "/" + XCTUnwrap(ids.dropFirst().first))
        XCTAssertEqual(local.bytes,pdf.bytes)
        await store.restore()
        let sent = await server.messages
        let uploaded = await server.uploads
        XCTAssertEqual(uploaded,Array(ids.prefix(2)))
        XCTAssertEqual(sent,Array(ids.suffix(1)))
        XCTAssertTrue(store.queued.isEmpty)
    }

    @MainActor func testShoppingListCanBeCreatedRenamedAndFilledOffline() async throws {
        let server = OfflineService()
        let store = await ready(server)
        _ = try await store.repository.get(.shopping,as:NamedLists.self)
        await server.network(true)
        await store.restore()
        try await store.change(.shopping,.post,["name":"Дом"])
        let names:NamedLists = try await store.repository.get(.shopping)
        let list = try XCTUnwrap(names.lists.first)
        try await store.change(.shopping,.patch,["id":.s(list.id),"name":"Покупки"])
        var product = ProductDraft(nil)
        product.title = "Хлеб"
        try await store.change(.entries,.post,product.payload(list:list))
        let items = try await store.repository.products(list)
        XCTAssertEqual(items.entries.count,1)
        await server.network(false)
        await store.restore()
        let writes = await server.writes
        XCTAssertEqual(writes.count,3)
        guard writes.count == 3 else { return }
        XCTAssertEqual(writes[0]["after"],writes[1]["before"])
        XCTAssertEqual(writes[2]["body"]?.fields["details"]?.fields["shoppingListId"],.s(list.id))
        XCTAssertTrue(store.queued.isEmpty)
    }

    @MainActor func testConfirmedShoppingDeleteProjectsProductsAndSendsOneScopedDeletion() async throws {
        let server = OfflineService()
        let store = await ready(server)
        _ = try await store.repository.get(.shopping,as:NamedLists.self)
        await server.network(true)
        await store.restore()
        try await store.change(.shopping,.post,["name":"Дом"])
        let names:NamedLists = try await store.repository.get(.shopping)
        let list = try XCTUnwrap(names.lists.first)
        var product = ProductDraft(nil)
        product.title = "Кофе"
        try await store.change(.entries,.post,product.payload(list:list))
        try await store.remove(.shopping,id:list.id,extra:["deleteItems":"1"])
        let current:NamedLists = try await store.repository.get(.shopping)
        let items = try await store.repository.products(list)
        XCTAssertTrue(current.lists.isEmpty)
        XCTAssertTrue(items.entries.isEmpty)
        await server.network(false)
        await store.restore()
        let writes = await server.writes
        XCTAssertEqual(writes.last?["deleteItems"],.flag(true))
        XCTAssertEqual(writes.last?["before"]?.fields["id"],.s(list.id))
        XCTAssertEqual(writes.last?["after"],.null)
        XCTAssertTrue(store.queued.isEmpty)
    }

    func testAlbumShowsQueuedPhotoCountAndExplicitCover() {
        let space = SyncSpace(scope:"user:pair",membership:String(repeating:"a",count:64))
        var page = SyncPage(payload:["albums":.list([.object(["id":"a","visibility":"shared","photoCount":.number(21)])])],versions:[:])
        let upload = PendingWrite(space:space,key:"p",path:Resource.photos.path,method:"POST",
                                  body:["albumId":"a","visibility":"shared"],target:"p")
        page.project(upload,path:Resource.albums.path,query:[:])
        XCTAssertEqual(page.payload["albums"]?.items.first?.fields["photoCount"],.number(22))
        XCTAssertEqual(page.payload["albums"]?.items.first?.fields["coverUrl"],.s(Resource.photos.path + "/p"))
        let cover = PendingWrite(space:space,key:"c",path:Resource.albums.path,method:"PATCH",body:["coverPhotoId":"q"],target:"a")
        page.project(cover,path:Resource.albums.path,query:[:])
        XCTAssertEqual(page.payload["albums"]?.items.first?.fields["coverUrl"],.s(Resource.photos.path + "/q?variant=thumbnail"))
    }

    func testCalendarFinanceTripsAndEntriesProjectLocally() throws {
        let space = SyncSpace(scope:"user:pair",membership:String(repeating:"a",count:64))
        for (resource,group,values) in [(Resource.events,"events",["startsAt":"2026-01-01"] as Fields),
                                       (.finance,"expenses",["kind":"expense"]),
                                       (.entries,"entries",["kind":"collection"]),
                                       (.trips,"trips",["status":"planned"])] {
            var page = SyncPage(payload:[group:.list([])],versions:[:])
            let item = PendingWrite(space:space,key:"local",path:resource.path,method:"POST",body:values,target:"local")
            page.project(item,path:resource.path,query:[:])
            XCTAssertEqual(page.payload[group]?.items.first?.fields["id"],"local")
        }
    }
}
