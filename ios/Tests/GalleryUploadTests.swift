import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TWOData

// Use the full upload/POST/complete client protocol, not MockServer.insert.
private actor GalleryEndpoint: Transport {
    let album = UUID().uuidString.lowercased()
    var brokenSession = false
    var blockedTickets = 0
    var dropReceipt = false
    var loseFirstTicket = false
    var stored = Set<String>()
    var tickets = [String]()
    var uploads = 0
    var pending: String?
    func cancel() {}
    func interrupt() { brokenSession = true; loseFirstTicket = true; dropReceipt = true }
    func blockStart() { blockedTickets = 2 }
    func result() -> (Int, Int, [String]) { (stored.count, uploads, tickets) }
    func execute(_ request: URLRequest) throws -> Reply {
        let malformed = Reply(status: 200, data: Data("{".utf8))
        func json(_ data: Fields, status: Int = 200) throws -> Reply {
            Reply(status: status, data: try JSONEncoder().encode(data))
        }
        if request.url?.host == "s3.twcstorage.ru" {
            XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
            XCTAssertNotNil(pending)
            XCTAssertTrue(request.httpBody?.contains(Data("name=\"file\"".utf8)) == true)
            uploads += 1
            return Reply(status: 204, data: Data())
        }
        XCTAssertNotNil(request.value(forHTTPHeaderField: "Cookie"))
        switch request.url?.path {
        case Resource.me.path:
            if brokenSession { brokenSession = false; return malformed }
            return try json(["user":.object(["id":"u","email":"a@example.invalid"])])
        case Resource.mine.path:
            return try json(["members":.list([.object(["user_id":"u","role":"owner"])]),
                             "couple":.object(["id":"pair","name":"TWO","role":"owner"])])
        case Resource.photos.path:
            let body = try JSONDecoder().decode(Fields.self, from: XCTUnwrap(request.httpBody))
            let id = try XCTUnwrap(body["id"]?.text)
            XCTAssertNotNil(UUID(uuidString:id))
            if body["action"] == "upload" {
                XCTAssertEqual(body["albumId"], .s(album))
                XCTAssertEqual(body["confirmShare"], .flag(true))
                XCTAssertEqual(body["visibility"], "shared")
                tickets.append(id)
                if blockedTickets > 0 { blockedTickets -= 1; return malformed }
                if stored.contains(id) { return try json(["id":.s(id),"alreadyCompleted":.flag(true)]) }
                if let pending { XCTAssertEqual(id, pending) }
                pending = id
                if loseFirstTicket { loseFirstTicket = false; return malformed }
                return try json(["id":.s(id),"url":"https://s3.twcstorage.ru/fixture",
                                 "fields":.object(["key":.s(id),"Content-Type":"image/heic"])])
            }
            XCTAssertEqual(body["action"], "complete")
            XCTAssertEqual(pending, id)
            pending = nil
            XCTAssertTrue(stored.insert(id).inserted)
            if dropReceipt && stored.count == 6 { dropReceipt = false; return malformed }
            return try json(["success":.flag(true),"id":.s(id)], status:201)
        default: throw Failure.blocked
        }
    }
}

final class GalleryUploadTests: XCTestCase {
    @MainActor private func ready(_ server: GalleryEndpoint) async -> Store {
        let vault = MemoryVault()
        await vault.write(Credentials(value:String(repeating:"d",count:64),expires:Date().addingTimeInterval(3600)))
        let client = Client(environment:.mock, transport:server, vault:vault)
        let store = Store(repository:Repository(client:client, cache:OfflineCache()))
        await store.restore()
        return store
    }

    @MainActor func testFortyInSharedAlbumWithUnreadableSessionTicketAndReceipt() async throws {
        let server = GalleryEndpoint()
        let store = await ready(server)
        let revision = store.revision
        await server.interrupt()
        await store.restore(revalidating:true)
        XCTAssertNil(store.notice)
        XCTAssertEqual(store.revision,revision)
        let queue = GalleryUploadQueue(count:40)
        var reads = [Int]()
        var confirmed = 0
        let fields: Fields = ["albumId":.s(server.album),"visibility":"shared","confirmShare":.flag(true)]
        try await queue.upload(to:store,fields:fields,caption:"",takenAt:nil) { index in
            reads.append(index)
            return MediaFile(bytes:Data([UInt8(index)]),type:"image/heic")
        } progress: { updated, _ in confirmed = updated.completed }
        let (stored, uploads, tickets) = await server.result()
        XCTAssertEqual(confirmed,40)
        XCTAssertEqual(reads,Array(0..<40))
        XCTAssertEqual(stored,40)
        XCTAssertEqual(uploads,40)
        XCTAssertEqual(tickets.count,42)
        XCTAssertEqual(Set(tickets).count,40)
        XCTAssertEqual(store.revision,revision+1)
        XCTAssertFalse(store.busy)
    }

    @MainActor func testBackgroundTransferPausesAndResumesWithoutBlockingEdits() async throws {
        let server = GalleryEndpoint()
        let store = await ready(server)
        let fields: Fields = ["albumId":.s(server.album),"visibility":"shared","confirmShare":.flag(true)]
        var pause = true
        let job = GalleryTransfer(queue:.init(count:2),fields:fields,caption:"",takenAt:nil) { index in
            XCTAssertFalse(store.busy)
            if index == 1 && pause { pause = false; throw CancellationError() }
            return MediaFile(bytes:Data([UInt8(index)]),type:"image/heic")
        }
        store.galleryUpload = job
        job.start(in:store)
        while job.running { try await Task.sleep(nanoseconds:5_000_000) }
        XCTAssertEqual(job.queue.remaining,1)
        XCTAssertNotNil(job.problem)
        job.start(in:store)
        while job.running { try await Task.sleep(nanoseconds:5_000_000) }
        XCTAssertNil(store.galleryUpload)
        XCTAssertEqual(job.queue.remaining,0)
        XCTAssertNil(job.problem)
        let (stored, uploads, _) = await server.result()
        XCTAssertEqual(stored,2)
        XCTAssertEqual(uploads,2)
    }

    @MainActor func testNoSilentDismissalOrLostSelectionOnPersistentStartFailure() async throws {
        let server = GalleryEndpoint()
        let store = await ready(server)
        await server.blockStart()
        let fields: Fields = ["albumId":.s(server.album),"visibility":"shared","confirmShare":.flag(true)]
        var queue = GalleryUploadQueue(count:40)
        let first = queue.batches.first?.first?.id
        let file = MediaFile(bytes:Data([1]),type:"image/heic")
        do {
            try await queue.upload(to:store,fields:fields,caption:"",takenAt:nil,read:{ _ in file },
                                   progress:{ queue = $0; _ = $1 })
            XCTFail("The form must remain open")
        } catch Failure.input(let message) { XCTAssertTrue(message.contains("Продолжить")) }
        XCTAssertEqual(queue.remaining,40)
        XCTAssertEqual(queue.batches.first?.first?.id,first)
        try await queue.upload(to:store,fields:fields,caption:"",takenAt:nil,read:{ _ in file },
                               progress:{ queue = $0; _ = $1 })
        XCTAssertEqual(queue.remaining,0)
        let (stored, uploads, tickets) = await server.result()
        XCTAssertEqual(stored,40)
        XCTAssertEqual(uploads,40)
        XCTAssertEqual(Set(tickets).count,40)
    }
}
