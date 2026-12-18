import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TWOData

private actor InvitationServer: Transport {
    private var user = "creator"
    private var space: String?
    private var partner = false
    private var active = false
    private var expiry = "2030-01-08T00:00:00.000Z"
    private(set) var writes: [String] = []
    let restoredUser: String
    let restoredSpace: String

    init(user: String = "creator", space: String = "first") {
        restoredUser = user
        restoredSpace = space
    }

    func setPartner(_ present: Bool) { partner = present }
    func setActive(_ value: Bool) { active = value }
    func replaceOnWeb() { expiry = "2030-01-09T00:00:00.000Z" }
    func switchAccount() { user = "other" }
    func cancel() {}

    func execute(_ request: URLRequest) throws -> Reply {
        guard let url = request.url, url.host == ServiceEnvironment.mock.host else { throw Failure.blocked }
        let route = (request.httpMethod ?? "") + " " + url.path
        if request.httpMethod != "GET" { writes.append(route) }
        func json(_ data: Fields, status: Int = 200) throws -> Reply {
            Reply(status: status, data: try JSONEncoder().encode(data))
        }
        func invitation(_ code: String) -> Fields {
            ["code": .s(code), "link": .s("https://mock.two.invalid/join/" + String(repeating: "a", count: 64)),
             "expiresInDays": .number(7)]
        }
        switch route {
        case "GET /api/auth/me":
            return try json(["user": .object(["id": .s(user), "email": "test@example.invalid"])])
        case "GET /api/couples/mine":
            guard let space else { return try json(["couple": .null, "members": .list([])]) }
            var members: [Value] = [.object(["user_id": .s(user), "role": "owner"])]
            if partner { members.append(.object(["user_id": "partner", "role": "member"])) }
            return try json(["couple": .object(["id": .s(space), "name": "Дом", "role": "owner"]),
                             "members": .list(members)])
        case "POST /api/couples/create":
            guard try JSONDecoder().decode(Fields.self, from: request.httpBody ?? Data()) == ["name": "Дом"]
            else { throw Failure.invalid }
            space = restoredSpace
            user = restoredUser
            active = true
            return try json(["success": .flag(true), "couple": .object(["id": "first", "name": "Дом"]),
                             "invite": .object(invitation("ABCDEF123456"))], status: 201)
        case "GET /api/couples/invite":
            return try json(["active": .flag(active), "expiresAt": active ? .s(expiry) : .null])
        case "DELETE /api/couples/invite":
            active = false
            return try json(["success": .flag(true)])
        case "POST /api/couples/invite":
            active = true
            return try json(invitation("123456ABCDEF"))
        default: throw Failure.invalid
        }
    }
}

final class FirstInvitationTests: XCTestCase {
    @MainActor private func create(_ server: InvitationServer) async throws -> Store {
        let vault = MemoryVault()
        await vault.write(Credentials(value: String(repeating: "a", count: 64), expires: Date().addingTimeInterval(3600)))
        let client = Client(environment: .mock, transport: server, vault: vault)
        let store = Store(repository: Repository(client: client, cache: OfflineCache()))
        await store.restore()
        XCTAssertEqual(store.access, .setup)
        try await store.createSpace(name: "Дом")
        XCTAssertEqual(store.access, .ready)
        return store
    }

    @MainActor func testNestedInviteIsAvailableAfterRestoreWithoutAnotherWriteAndNeverCached() async throws {
        let server = InvitationServer()
        let store = try await create(server)
        await store.restore()
        let status = try await store.invitationStatus()
        XCTAssertTrue(status.active)
        XCTAssertEqual(store.outgoingInvitation?.code, "ABCDEF123456")
        let writes = await server.writes
        XCTAssertEqual(writes, ["POST /api/couples/create"])
        let restarted = Store(repository: store.repository)
        await restarted.restore()
        XCTAssertEqual(restarted.access, .ready)
        XCTAssertNil(restarted.outgoingInvitation)
        let persisted = try JSONEncoder().encode(store.workspace)
        XCTAssertFalse(String(decoding: persisted, as: UTF8.self).contains("ABCDEF123456"))
    }

    @MainActor func testMismatchDuringInitialRestoreDropsCode() async throws {
        for server in [InvitationServer(space: "other"), InvitationServer(user: "other")] {
            let store = try await create(server)
            XCTAssertNil(store.outgoingInvitation)
        }
    }

    @MainActor func testRevokeRecreateAndRemoteRevocation() async throws {
        let server = InvitationServer()
        let store = try await create(server)
        try await store.change(.invite, .delete)
        XCTAssertNil(store.outgoingInvitation)
        try await store.createInvitation()
        XCTAssertEqual(store.outgoingInvitation?.code, "123456ABCDEF")
        await server.setActive(false)
        _ = try await store.invitationStatus()
        XCTAssertNil(store.outgoingInvitation)
    }

    @MainActor func testPartnerJoiningAndAccountChangeDropInvite() async throws {
        let server = InvitationServer()
        let store = try await create(server)
        await server.setPartner(true)
        await store.restore()
        XCTAssertNil(store.outgoingInvitation)
        await server.setPartner(false)
        await store.restore()
        XCTAssertNil(store.outgoingInvitation)
        try await store.createInvitation()
        await server.switchAccount()
        await store.restore()
        XCTAssertNil(store.outgoingInvitation)
    }

    @MainActor func testReplacementOnWebHidesOldCodeEvenWhileActive() async throws {
        let server = InvitationServer()
        let store = try await create(server)
        _ = try await store.invitationStatus()
        await server.replaceOnWeb()
        let status = try await store.invitationStatus()
        XCTAssertTrue(status.active)
        XCTAssertNil(store.outgoingInvitation)
    }

    @MainActor func testLockAndForgetDropInviteWithoutRevokingIt() async throws {
        let server = InvitationServer()
        let store = try await create(server)
        await store.handle(Failure.locked)
        XCTAssertNil(store.outgoingInvitation)
        try await store.unlock()
        XCTAssertNil(store.outgoingInvitation)
        try await store.createInvitation()
        await store.forget(keepLink: true)
        XCTAssertNil(store.outgoingInvitation)
        let writes = await server.writes
        XCTAssertEqual(writes, ["POST /api/couples/create", "POST /api/couples/invite"])
    }

    @MainActor func testLegacyCreationWithAcknowledgementOnly() async throws {
        let client = Client(environment: .mock, transport: MockServer(paired: false), vault: MemoryVault())
        let store = Store(repository: Repository(client: client, cache: OfflineCache()))
        try await store.signIn(email: "test@example.invalid", password: UUID().uuidString)
        try await store.createSpace(name: "Дом")
        XCTAssertEqual(store.access, .ready)
        XCTAssertNil(store.outgoingInvitation)
        try await store.createInvitation()
        XCTAssertEqual(store.outgoingInvitation?.code, "ПРИМЕР")
    }
}
