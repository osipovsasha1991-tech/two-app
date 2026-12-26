#if SWIFT_PACKAGE && TWO_LIVE_BETA
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TWOData

private actor EmailTransport: Transport {
    var count = 0
    func cancel() {}
    func execute(_ request: URLRequest) async throws -> Reply {
        count += 1
        XCTAssertEqual(request.url?.absoluteString, "https://only-two.ru/api/auth/check-email")
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(request.httpMethod, "POST")
        let data = try XCTUnwrap(request.httpBody)
        let fields = try JSONDecoder().decode([String:String].self, from: data)
        XCTAssertEqual(Set(fields.keys), ["email"])
        guard let email = fields["email"] else { throw Failure.invalid }
        if email == "missing@example.com" { return Reply(status: 200, data: Data("{}".utf8)) }
        let body = ["success": true, "accountExists": email == "existing@example.com"]
        return Reply(status: 200, data: try JSONEncoder().encode(body))
    }
}

private actor SafetyTransport: Transport {
    func cancel() {}
    func execute(_ request: URLRequest) async throws -> Reply {
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.host, "only-two.ru")
        XCTAssertNotNil(request.value(forHTTPHeaderField: "Cookie"))
        let body = try JSONDecoder().decode(Fields.self, from: XCTUnwrap(request.httpBody))
        if request.url?.path == "/api/safety/report" {
            XCTAssertEqual(body["reason"]?.text, "abuse")
            XCTAssertNil(body["text"])
        } else {
            XCTAssertEqual(request.url?.path, "/api/safety/block")
            XCTAssertEqual(body["partnerId"]?.text, "partner")
        }
        return Reply(status: 200, data: Data(#"{"success":true}"#.utf8))
    }
}

private actor DeletionTransport: Transport {
    func cancel() {}
    func execute(_ request: URLRequest) async throws -> Reply {
        XCTAssertEqual(request.url?.absoluteString, "https://only-two.ru/api/auth/delete-account")
        XCTAssertNotNil(request.value(forHTTPHeaderField: "Cookie"))
        if request.httpMethod == "GET" {
            return Reply(status: 200, data: Data(#"{"available":true,"days":7}"#.utf8))
        }
        XCTAssertEqual(request.httpMethod, "POST")
        return Reply(status: 202, data: Data(#"{"accepted":true,"days":7}"#.utf8))
    }
}

final class LiveBetaTests: XCTestCase {
    func testAuthenticatedSafetyRequests() async throws {
        let vault = MemoryVault()
        await vault.write(Credentials(value:String(repeating:"a",count:64), expires:Date().addingTimeInterval(600)))
        let client = Client(environment:.production,transport:SafetyTransport(),vault:vault)
        let report: Fields = ["kind":"message", "id":"item", "reason":"abuse"]
        let block: Fields = ["partnerId":"partner", "confirm":.flag(true)]
        _ = try await client.write(.report, body:report, as:Acknowledged.self)
        _ = try await client.write(.blockPartner, body:block, as:Acknowledged.self)
    }

    func testAuthenticatedDeletionRequest() async throws {
        let vault = MemoryVault()
        await vault.write(Credentials(value:String(repeating:"a",count:64), expires:Date().addingTimeInterval(600)))
        let client = Client(environment:.production,transport:DeletionTransport(),vault:vault)
        let repo = Repository(client:client,cache:OfflineCache())
        let terms = try await repo.deletion()
        XCTAssertTrue(terms.available)
        XCTAssertEqual(terms.days, 7)
        let receipt = try await client.write(.deletion,body:["confirm":true],as:Receipt.self)
        XCTAssertTrue(receipt.accepted)
        XCTAssertEqual(receipt.days, terms.days)
    }

    func testEmailFirstDistinguishesLoginAndRegistration() async throws {
        let transport = EmailTransport()
        let vault = MemoryVault()
        let client = Client(environment: .production, transport: transport, vault: vault)
        let login = try await client.emailStep("  Existing@EXAMPLE.com ")
        let signup = try await client.emailStep("new@example.com")
        XCTAssertEqual(login, .login("existing@example.com"))
        XCTAssertEqual(signup, .signup("new@example.com"))
        let session = await vault.read()
        XCTAssertNil(session)
    }

    func testEmailCheckNeverDefaultsToSignupOrOverwritesSession() async throws {
        let transport = EmailTransport()
        let vault = MemoryVault()
        let client = Client(environment: .production, transport: transport, vault: vault)
        do { _ = try await client.emailStep("bad"); XCTFail() } catch Failure.input(_) {}
        do { _ = try await client.emailStep("missing@example.com"); XCTFail() } catch Failure.invalid {}
        await vault.write(Credentials(value:String(repeating:"a",count:64), expires:Date().addingTimeInterval(600)))
        do { _ = try await client.emailStep("new@example.com"); XCTFail() } catch Failure.blocked {}
        let count = await transport.count
        XCTAssertEqual(count, 1)
    }

    func testVehicleReminderKeepsItsCalendarDestination() throws {
        let data = Data(#"{"id":"notice","kind":"event","title":"ТО","body":"Скоро","target_date":"2027-01-03","vehicle_event_id":"auto-vehicle-1-service-2027-01-03"}"#.utf8)
        let note = try JSONDecoder().decode(Notice.self,from:data)
        XCTAssertEqual(note.route,SpaceRoute(tab:.calendar,eventDate:"2027-01-03",eventID:"auto-vehicle-1-service-2027-01-03"))
        XCTAssertEqual(CalendarCategory.label("vehicle"),"Автомобиль")
    }
    func testLiveServiceKeepsTheTestFlightWidgetContainerAndLinks() throws {
        let environment = ServiceEnvironment.current
        XCTAssertEqual(environment, .production)
        XCTAssertEqual(environment.host, "only-two.ru")
        XCTAssertEqual(environment.origin, "https://only-two.ru")
        #if TWO_LAB
        XCTAssertEqual(environment.widgetIdentity, .lab)
        XCTAssertEqual(WidgetIdentity.current, .lab)
        XCTAssertEqual(WidgetIdentity.current.appGroup, "group.ru.only-two.app.lab")
        XCTAssertEqual(WidgetIdentity.current.displayName, "TWO Lab")
        let scheme = "two-lab"
        #else
        XCTAssertEqual(environment.widgetIdentity, .staging)
        XCTAssertEqual(WidgetIdentity.current, .staging)
        XCTAssertEqual(WidgetIdentity.current.appGroup, "group.ru.only-two.app.staging")
        XCTAssertEqual(WidgetIdentity.current.displayName, "TWO")
        let scheme = "two-staging"
        #endif
        for calendar in [false, true] {
            let link = try XCTUnwrap(WidgetIdentity.current.url(calendar: calendar))
            XCTAssertEqual(link.absoluteString, scheme + (calendar ? "://space?tab=calendar" : "://space"))
            let other = try XCTUnwrap(URL(string: (scheme == "two-lab" ? "two-staging" : "two-lab") + "://space"))
            XCTAssertNil(Incoming.parse(other, environment: environment))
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
