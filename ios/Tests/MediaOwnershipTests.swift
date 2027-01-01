import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TWOData

final class MediaOwnershipTests: XCTestCase {
    func testMemoryPriorityAndStaleDateLabels() throws {
        let data = Data("""
        {"recentMemories":[{"id":"month","url":"/m","taken_at":"2026-01-23"},{"id":"other","url":"/o","taken_at":"2024-01-01"}],
         "onThisDay":[{"id":"same","url":"/s","taken_at":"2026-01-01"}]}
        """.utf8)
        var summary = try JSONDecoder().decode(Summary.self,from:data)
        XCTAssertEqual(summary.memories(on:"2027-01-01").photos.map(\.id),["same"])
        XCTAssertEqual(summary.memories(on:"2027-01-02").title,"В этом месяце год назад")
        XCTAssertEqual(summary.memories(on:"2027-02-01").title,"Недавние воспоминания")
        summary.memoryDay = "2027-01-01"
        summary.memoryPeriod = "day"
        XCTAssertEqual(summary.memories(on:"2027-01-01").title,"В этот день год назад")
        XCTAssertEqual(summary.memories(on:"2027-01-01").photos.map(\.id),["same"])
        XCTAssertEqual(summary.memories(on:"2027-01-02").title,"Недавние воспоминания")
    }

    func testGallerySelectionBatchesInPickerOrderWithoutCappingSelection() {
        for count in [0, 1, 5, 6, 12, 150, 501] {
            let queue = GalleryUploadQueue(count: count)
            let groups = queue.batches
            XCTAssertEqual(groups.count, (count + 4) / 5)
            XCTAssertTrue(groups.allSatisfy { (1...5).contains($0.count) })
            XCTAssertEqual(groups.flatMap { $0.map(\.index) }, Array(0..<count))
            XCTAssertEqual(Set(groups.flatMap { $0.map(\.id) }).count, count)
        }
    }

    func testGalleryResumeSkipsSuccessesAndKeepsIDsAcrossBatchBoundaries() {
        var queue = GalleryUploadQueue(count: 12)
        let items = queue.batches.flatMap { $0 }
        // One failed item, then an interruption in the second batch.
        for item in items.prefix(7) where item.index != 1 { queue.confirm(item) }
        queue.confirm(items[0])
        XCTAssertEqual(queue.completed, 6)
        let retry = queue.batches
        XCTAssertEqual(retry.map { $0.map(\.index) }, [[1],[7,8,9],[10,11]])
        XCTAssertEqual(retry.first?.first?.id, items[1].id)
        XCTAssertEqual(retry.last?.last?.id, items[11].id)
        for item in retry.joined() { queue.confirm(item) }
        XCTAssertTrue(queue.batches.isEmpty)
        XCTAssertEqual(queue.remaining, 0)
        var replacement = GalleryUploadQueue(count: 1)
        replacement.confirm(items[0])
        XCTAssertEqual(replacement.remaining, 1)
    }

    func testResumeKeepsOriginalBatchNumbersForTwentyThreePhotos() throws {
        var queue = GalleryUploadQueue(count:23)
        let items = Array(queue.batches.joined())
        for item in items.prefix(15) { queue.confirm(item) }
        XCTAssertEqual(queue.remaining,8)
        XCTAssertEqual(queue.batchCount,5)
        XCTAssertEqual(queue.label(for:try XCTUnwrap(queue.batches.first?.first)), "Партия 4 из 5 · фото 16")
        XCTAssertEqual(queue.label(for:items[22]), "Партия 5 из 5 · фото 23")
    }

    func testPortraitCacheIsVersionedAndLimitedToCurrentMembers() throws {
        let me=UUID().uuidString, other=UUID().uuidString, version=String(repeating:"a",count:24)
        let scope=Scope(user:me,pair:"space",participants:[me,other])
        let path=try XCTUnwrap(MediaFile.portrait("/api/profile/avatar",user:me,version:version))
        XCTAssertEqual(path,MediaFile.portrait("/api/profile/avatar?userId="+me,user:me,version:version))
        let name=try XCTUnwrap(MediaFile.photoCacheName(path,scope:scope))
        XCTAssertNotEqual(name,MediaFile.photoCacheName(path.replacingOccurrences(of:version,with:String(repeating:"b",count:24)),scope:scope))
        XCTAssertNil(MediaFile.photoCacheName(path,scope:Scope(user:other,pair:nil)))
        XCTAssertNil(MediaFile.photoCacheName("/api/profile/avatar",scope:scope))
        XCTAssertNil(MediaFile.photoCacheName(path+"&download=1",scope:scope))
        let photo="/api/couples/photos/"+UUID().uuidString
        XCTAssertNotEqual(MediaFile.photoCacheName(photo,scope:scope),MediaFile.photoCacheName(photo+"?variant=thumbnail",scope:scope))
        XCTAssertNil(MediaFile.photoCacheName(photo+"?download=1",scope:scope))
    }
    func testSharedMediaWithUnknownOwnerDoesNotBreakOtherRows() throws {
        let data = Data("""
        {
          "photos": [
            {"id":"a","url":"/a","visibility":"shared","isMine":null,"isFavorite":true},
            {"id":"b","url":"/b","visibility":"shared","isMine":true,"isFavorite":false},
            {"id":"c","url":"/c","visibility":"shared","isMine":false,"isFavorite":false}
          ],
          "albums": [
            {"id":"a","title":"A","visibility":"shared","isMine":null},
            {"id":"b","title":"B","visibility":"shared","isMine":true},
            {"id":"c","title":"C","visibility":"shared","isMine":false}
          ]
        }
        """.utf8)
        let photos = try JSONDecoder().decode(PhotoPage.self, from: data).photos
        let albums = try JSONDecoder().decode(AlbumList.self, from: data).albums
        XCTAssertEqual(photos.map(\.isMine), [false, true, false])
        XCTAssertEqual(photos.map(\.isFavorite), [true, false, false])
        XCTAssertEqual(albums.map(\.isMine), [false, true, false])
        XCTAssertTrue(albums.allSatisfy { $0.matches(scope: "shared", search: "") })
    }

    func testPrivateAlbumsRequireExplicitOwnershipEvenInSearchAndTrips() throws {
        for (raw, owner) in [("null", false), ("false", false), ("true", true)] {
            let json = """
            {"id":"a","title":"Holiday","tripId":"trip","visibility":"private","isMine":\(raw)}
            """
            let album = try JSONDecoder().decode(Album.self, from: Data(json.utf8))
            XCTAssertEqual(album.isMine, owner)
            for scope in ["", "private", "trips"] {
                XCTAssertEqual(album.matches(scope: scope, search: ""), owner)
                XCTAssertEqual(album.matches(scope: scope, search: "holiday"), owner)
            }
            XCTAssertFalse(album.matches(scope: "shared", search: ""))
        }
    }

    func testPrivatePhotoCannotBePublishedOrOpenedWithoutExplicitOwnership() async throws {
        let id = UUID().uuidString
        for (raw, owner) in [("null", false), ("false", false), ("true", true)] {
            let data = Data("""
            {"photos":[{"id":"\(id)","url":"/a","visibility":"private","isMine":\(raw),"isFavorite":false}]}
            """.utf8)
            let page = try JSONDecoder().decode(PhotoPage.self, from: data)
            let photo = try XCTUnwrap(page.photos.first)
            XCTAssertEqual(Permission.mayPublish(photo), owner)
            let vault = MemoryVault()
            await vault.write(Credentials(value: String(repeating: "a", count: 64), expires: Date().addingTimeInterval(3600)))
            let client = Client(environment: .mock, transport: PhotoFixture(data), vault: vault)
            let repository = Repository(client: client, cache: OfflineCache())
            do {
                let opened = try await repository.photo(id: id)
                XCTAssertTrue(owner)
                XCTAssertEqual(opened.id, id)
            } catch Failure.missing {
                XCTAssertFalse(owner)
            }
        }
    }

    func testMissingOrMalformedOwnershipAndNullFavoriteRemainInvalid() {
        for field in ["", ",\"isMine\":\"true\"", ",\"isMine\":1"] {
            let photo = #"{"id":"a","url":"/a","visibility":"private","isFavorite":false\#(field)}"#
            let album = #"{"id":"a","title":"A","visibility":"private"\#(field)}"#
            XCTAssertThrowsError(try JSONDecoder().decode(Photo.self, from: Data(photo.utf8)))
            XCTAssertThrowsError(try JSONDecoder().decode(Album.self, from: Data(album.utf8)))
        }
        let photo = #"{"id":"a","url":"/a","visibility":"shared","isMine":null,"isFavorite":null}"#
        XCTAssertThrowsError(try JSONDecoder().decode(Photo.self, from: Data(photo.utf8)))
    }
}

private actor PhotoFixture: Transport {
    let data: Data
    init(_ data: Data) { self.data = data }
    func cancel() {}
    func execute(_ request: URLRequest) throws -> Reply {
        guard request.url?.host == ServiceEnvironment.mock.host, request.url?.path == Resource.photos.path,
              request.httpMethod == "GET" else { throw Failure.blocked }
        return Reply(status: 200, data: data)
    }
}
