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
            guard field.waitForExistence(timeout: 90) else {
                let blocked = app.staticTexts["Параметры стенда не прошли проверку"].exists
                let host = app.staticTexts["stage.only-two.ru"].exists
                XCTFail("\(phase): missing admission field, blocked=\(blocked), hostVisible=\(host), state=\(app.state.rawValue)")
                return
            }
            let deadline = Date().addingTimeInterval(30)
            while !field.isHittable && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.5)
            }
            XCTAssertTrue(field.isHittable, "\(phase): admission field is covered")
            XCTAssertTrue(field.isEnabled, "\(phase): admission field is disabled")
            XCTAssertTrue(app.staticTexts["stage.only-two.ru"].exists, "\(phase): unexpected host")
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
