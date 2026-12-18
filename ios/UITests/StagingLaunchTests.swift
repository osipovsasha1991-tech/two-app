#if TWO_STAGING && targetEnvironment(simulator)
import XCTest

// Exercise the real Staging target. No credentials, taps or launch overrides.
final class StagingLaunchTests: XCTestCase {
    @MainActor func testFirstLaunchTwice() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = []
        app.launchEnvironment = [:]

        for phase in ["Cold", "Repeat"] {
            print("TWO_STAGE \(phase) launching")
            app.launch()
            XCTAssertTrue(app.wait(for: .runningForeground, timeout: 90),
                          "\(phase): TWO Stage did not reach the foreground")

            // Both the admission form and Basic Auth display the host. Only
            // the admission form has this secure field. A covered field fails.
            let field = app.secureTextFields["stage.setup.run"]
            let host = app.staticTexts["stage.setup.host"]
            guard field.waitForExistence(timeout: 90) else {
                // Emit only known states and counts. Never dump a GUI tree,
                // screenshots of an unknown screen, field contents or settings.
                let ui = app.descendants(matching: .any)
                let covered = ui["stage.privacy.cover"].exists
                let blocked = ui["stage.setup.blocked"].exists
                let basic = ui["stage.basic.user"].exists
                let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
                print("TWO_STAGE cover=\(covered) blocked=\(blocked) basic=\(basic) host=\(host.exists) run=\(ui["stage.setup.run"].exists)")
                print("TWO_STAGE windows=\(app.windows.count) labels=\(app.staticTexts.count) secure=\(app.secureTextFields.count) alerts=\(app.alerts.count) systemAlerts=\(springboard.alerts.count)")
                XCTFail("\(phase): missing admission field, state=\(app.state.rawValue)")
                return
            }
            let deadline = Date().addingTimeInterval(30)
            while !field.isHittable && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.5)
            }
            XCTAssertTrue(field.isHittable, "\(phase): admission field is covered")
            XCTAssertTrue(field.isEnabled, "\(phase): admission field is disabled")
            XCTAssertTrue(host.exists, "\(phase): missing host")
            XCTAssertEqual(host.label, "stage.only-two.ru", "\(phase): unexpected host")
            XCTAssertFalse(app.buttons["stage.setup.continue"].isEnabled, "\(phase): unapproved entry is enabled")
            XCTAssertEqual(app.state, .runningForeground)
            let shot = XCTAttachment(data: app.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
            shot.name = "TWOStage\(phase).png"
            shot.lifetime = .keepAlways
            add(shot)

            app.terminate()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 60),
                          "\(phase): previous process did not terminate")
            print("TWO_STAGE \(phase) admission verified and process stopped")
        }
    }
}
#endif
