import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TWOData

private actor SuspendLogin: Transport {
    let mock = MockServer()
    var waiting = false
    private var first = true
    private var callback: CheckedContinuation<Void, Never>?

    func execute(_ request: URLRequest) async throws -> Reply {
        if first, request.url?.path == Resource.me.path {
            first = false
            waiting = true
            await withCheckedContinuation { callback = $0 }
            throw CancellationError()
        }
        return try await mock.execute(request)
    }
    func cancel() {
        callback?.resume()
        callback = nil
    }
}

final class AccountInputTests: XCTestCase {
    func testAccountValidationMatchesServer() {
        XCTAssertTrue(AccountInput.validEmail("qa+tag@example.invalid"))
        XCTAssertTrue(AccountInput.validEmail(String(repeating: "я", count: 32) + "@example.invalid"))
        for bad in ["missing@", "a@b", "a@.b.c", "a @b.c", "a@b..c", "a@b.c.", "a@b.c@d.e",
                    String(repeating: "я", count: 33) + "@example.invalid"] {
            XCTAssertFalse(AccountInput.validEmail(bad))
        }
        XCTAssertFalse(AccountInput.validPassword("abcde"))
        XCTAssertTrue(AccountInput.validPassword("🐈🐈🐈"))
        XCTAssertTrue(AccountInput.validPassword(String(repeating: "я", count: 36)))
        XCTAssertFalse(AccountInput.validPassword(String(repeating: "я", count: 37)))
    }

    @MainActor func testBackgroundBetweenLoginAndProfileCanResume() async throws {
        let wire = SuspendLogin()
        let client = Client(environment: .mock, transport: wire, vault: MemoryVault())
        let store = Store(repository: Repository(client: client, cache: OfflineCache()))
        await store.restore()
        XCTAssertEqual(store.access, .signedOut)
        let task = Task { try await store.signIn(email: "anna@example.invalid", password: UUID().uuidString) }
        for _ in 0..<500 {
            if await wire.waiting { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        guard await wire.waiting else {
            task.cancel()
            await wire.cancel()
            return XCTFail("Expected a suspended profile request")
        }
        await store.background()
        try await task.value
        XCTAssertEqual(store.access, .starting)
        await store.restore()
        XCTAssertEqual(store.access, .ready)
        XCTAssertFalse(store.userID.isEmpty)
    }
}
