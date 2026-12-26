import XCTest
@testable import TWOData

final class StagingIdentityTests: XCTestCase {
    func testWidgetStorageAndKindsAreIsolated() {
        let stage = ServiceEnvironment.staging.widgetIdentity
        #if TWO_LIVE_BETA
        #if TWO_LAB
        XCTAssertEqual(ServiceEnvironment.production.widgetIdentity, .lab)
        XCTAssertNotEqual(WidgetIdentity.current.kind("together"), stage.kind("together"))
        #else
        XCTAssertEqual(ServiceEnvironment.production.widgetIdentity, stage)
        #endif
        let production = WidgetIdentity.standard
        #else
        let production = ServiceEnvironment.production.widgetIdentity
        #endif
        XCTAssertEqual(ServiceEnvironment.current.widgetIdentity, WidgetIdentity.current)
        XCTAssertEqual(ServiceEnvironment.mock.widgetIdentity, production)
        XCTAssertEqual(stage.appGroup, "group.ru.only-two.app.staging")
        XCTAssertEqual(production.appGroup, "group.ru.only-two.app")
        #if TWO_LIVE_BETA
        XCTAssertEqual(stage.displayName, "TWO")
        #else
        XCTAssertEqual(stage.displayName, "TWO Stage")
        #endif
        XCTAssertEqual(production.displayName, "TWO")
        for kind in ["together", "nextEvent", "anniversary"] {
            XCTAssertEqual(stage.kind(kind), "ru.only-two.app.staging." + kind)
            XCTAssertEqual(production.kind(kind), "ru.only-two.app." + kind)
        }
    }

    func testWidgetLinksOnlyOpenTheirOwnApp() throws {
        for calendar in [false, true] {
            let stage = try XCTUnwrap(WidgetIdentity.staging.url(calendar: calendar))
            let standard = try XCTUnwrap(WidgetIdentity.standard.url(calendar: calendar))
            let suffix = calendar ? "://space?tab=calendar" : "://space"
            XCTAssertEqual(stage.absoluteString, "two-staging" + suffix)
            XCTAssertEqual(standard.absoluteString, "two" + suffix)
            let route = Incoming.space(SpaceRoute(tab: calendar ? .calendar : .home))
            XCTAssertEqual(Incoming.parse(stage, environment: .staging), route)
            XCTAssertNil(Incoming.parse(standard, environment: .staging))
            #if TWO_LIVE_BETA
            #if TWO_LAB
            let lab = try XCTUnwrap(WidgetIdentity.lab.url(calendar: calendar))
            XCTAssertEqual(Incoming.parse(lab, environment: .production), route)
            XCTAssertNil(Incoming.parse(stage, environment: .production))
            XCTAssertNil(Incoming.parse(lab, environment: .staging))
            #else
            XCTAssertEqual(Incoming.parse(stage, environment: .production), route)
            #endif
            XCTAssertNil(Incoming.parse(standard, environment: .production))
            let standardEnvironments = [ServiceEnvironment.mock]
            #else
            let standardEnvironments = [ServiceEnvironment.production, .mock]
            #endif
            for environment in standardEnvironments {
                XCTAssertEqual(Incoming.parse(standard, environment: environment), route)
                XCTAssertNil(Incoming.parse(stage, environment: environment))
            }
        }
    }

    func testStagingSchemeOnlyAcceptsSpaceRoutes() throws {
        for value in ["two-staging://other", "two-staging://space/setup",
                      "two-staging://space?tab=home&tab=calendar",
                      "two-staging://space?token=" + String(repeating: "a", count: 64)] {
            let url = try XCTUnwrap(URL(string: value))
            XCTAssertNil(Incoming.parse(url, environment: .staging))
        }
    }
}
