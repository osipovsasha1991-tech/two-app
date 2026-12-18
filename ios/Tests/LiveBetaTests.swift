#if SWIFT_PACKAGE && TWO_LIVE_BETA
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TWOData

private actor GuestTransport: Transport {
    var count = 0
    func cancel() {}
    func execute(_ request: URLRequest) async throws -> Reply {
        count += 1
        XCTAssertEqual(request.url?.absoluteString, "https://only-two.ru/api/auth/testflight-guest")
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(request.httpMethod, "POST")
        let data = try XCTUnwrap(request.httpBody)
        let fields = try JSONDecoder().decode([String:String].self, from: data)
        XCTAssertEqual(fields, ["key":"sample", "device":"phone", "transaction":"receipt"])
        return Reply(status: 200, data: Data(#"{"success":true}"#.utf8),
                     cookie: "two_session=" + String(repeating:"a", count:64) + "; Path=/; Secure; HttpOnly; Max-Age=3600")
    }
}

final class LiveBetaTests: XCTestCase {
    @MainActor func testSilentReceiptRecovery() async throws {
        var attempts = 0
        let result = try await guestReceipt(delay: 1) {
            attempts += 1
            if attempts == 1 { throw Failure.unavailable }
            return 7
        }
        XCTAssertEqual(result, 7)
        XCTAssertEqual(attempts, 2)
        do {
            let _: Int = try await guestReceipt(delay: 1) { attempts += 1; throw CancellationError() }
            XCTFail("Cancelled receipt read must not retry")
        } catch is CancellationError {}
        XCTAssertEqual(attempts, 3)
    }

    func testVehicleReminderKeepsItsCalendarDestination() throws {
        let data = Data(#"{"id":"notice","kind":"event","title":"ТО","body":"Скоро","target_date":"2027-01-03","vehicle_event_id":"auto-vehicle-1-service-2027-01-03"}"#.utf8)
        let note = try JSONDecoder().decode(Notice.self,from:data)
        XCTAssertEqual(note.route,SpaceRoute(tab:.calendar,eventDate:"2027-01-03",eventID:"auto-vehicle-1-service-2027-01-03"))
        XCTAssertEqual(CalendarCategory.label("vehicle"),"Автомобиль")
    }
    func testGuestSessionCannotReplaceAnExistingAccount() async throws {
        let transport = GuestTransport()
        let vault = MemoryVault()
        let client = Client(environment: .production, transport: transport, vault: vault)
        try await client.startGuest(transaction:"receipt", device:"phone", key:"sample")
        let first = await vault.read()
        XCTAssertNotNil(first)
        do {
            try await client.startGuest(transaction:"other", device:"phone", key:"other")
            XCTFail("Session replaced")
        } catch Failure.blocked {}
        let count = await transport.count
        XCTAssertEqual(count, 1)
    }

    func testLiveServiceKeepsTheTestFlightWidgetContainerAndLinks() throws {
        let environment = ServiceEnvironment.current
        XCTAssertEqual(environment, .production)
        XCTAssertEqual(environment.host, "only-two.ru")
        XCTAssertEqual(environment.origin, "https://only-two.ru")
        XCTAssertEqual(environment.widgetIdentity, .staging)
        XCTAssertEqual(WidgetIdentity.current, .staging)
        XCTAssertEqual(WidgetIdentity.current.appGroup, "group.ru.only-two.app.staging")
        XCTAssertEqual(WidgetIdentity.current.displayName, "TWO Stage")
        for calendar in [false, true] {
            let link = try XCTUnwrap(WidgetIdentity.current.url(calendar: calendar))
            XCTAssertEqual(link.absoluteString, calendar ? "two-staging://space?tab=calendar" : "two-staging://space")
            XCTAssertEqual(Incoming.parse(link, environment: environment),
                           .space(SpaceRoute(tab: calendar ? .calendar : .home)))
            let standard = try XCTUnwrap(WidgetIdentity.standard.url(calendar: calendar))
            XCTAssertNil(Incoming.parse(standard, environment: environment))
        }
    }

    func testPartnerCodeAndInvitationBelongToTheSelectedService() throws {
        let token = String(repeating: "0123456789abcdef", count: 4)
        let live = "https://only-two.ru/join/" + token
        let stage = "https://stage.only-two.ru/join/" + token
        XCTAssertEqual(try Incoming.betaInvitation(" abcdef123456 ", environment: .production),
                       ["code": "ABCDEF123456"])
        XCTAssertEqual(try Incoming.betaInvitation(live, environment: .production), ["token": .s(token)])
        XCTAssertEqual(try Incoming.betaInvitation(stage), ["token": .s(token)])
        XCTAssertThrowsError(try Incoming.betaInvitation(live))
        for invalid in [
            stage, "ABCDEF12345Z", token, String(live.dropLast()), live + "a",
            live + "?next=/space", live + "#fragment", live + "/",
            "http://only-two.ru/join/" + token,
            "https://only-two.ru.invalid/join/" + token,
            "https://user@only-two.ru/join/" + token,
            "https://only-two.ru:443/join/" + token,
            "https://only-two.ru/join/%30" + String(token.dropFirst()),
            "https://only-two.ru/auth/verify-email?token=" + token,
            "two-staging://space?token=" + token
        ] {
            XCTAssertThrowsError(try Incoming.betaInvitation(invalid, environment: .production), invalid)
        }
    }

    func testAnonymousRequestsUseLiveOriginWithoutStagingCredentials() throws {
        // Inspect request construction in memory. Do not send traffic.
        for resource in [Resource.login, .register] {
            let request = try Client.request(origin: .current, path: resource.path, query: [:], method: .post,
                                             body: nil, type: nil, credentials: nil)
            XCTAssertEqual(request.url?.absoluteString, "https://only-two.ru" + resource.path)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://only-two.ru")
            for name in ["Authorization", "Cookie", "X-TWO-Beta"] {
                XCTAssertNil(request.value(forHTTPHeaderField: name))
            }
        }
    }
}
#endif
