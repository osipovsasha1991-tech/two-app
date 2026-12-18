#if (TWO_STAGING || TWO_LIVE_BETA) && targetEnvironment(simulator)
import XCTest

// Run the selected beta app on a fresh simulator. Navigation between the two
// forms is local. Never type credentials or submit a form to the server.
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
            // SwiftUI can flatten accessibility containers. Require usable
            // controls on the real form, just as on the other launch paths.
            #if TWO_GUEST
            // The simulator cannot provide a signed device receipt. Fail closed, without a login form.
            XCTAssertTrue(app.staticTexts["Для гостевого входа установите TWO через TestFlight на iPhone."].waitForExistence(timeout: 45))
            XCTAssertFalse(app.textFields["auth.email"].exists)
            XCTAssertEqual(app.secureTextFields.count, 0)
            capture(app, "Guest\(phase)")
            #else
            let email = app.textFields["auth.email"]
            guard email.waitForExistence(timeout: 90) else {
                let ui = app.descendants(matching: .any)
                let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
                let locked = app.buttons["Разблокировать"].exists
                let retry = app.buttons["Повторить"].exists
                let blocked = ui["stage.setup.blocked"].exists
                print("TWO_STAGE locked=\(locked) retry=\(retry) blocked=\(blocked)")
                print("TWO_STAGE texts=\(app.textFields.count) secure=\(app.secureTextFields.count) buttons=\(app.buttons.count)")
                print("TWO_STAGE windows=\(app.windows.count) alerts=\(app.alerts.count) systemAlerts=\(springboard.alerts.count)")
                XCTFail("\(phase): missing beta sign-in, state=\(app.state.rawValue)")
                return
            }
            XCTAssertFalse(app.textFields["auth.name"].exists)
            checkForm(app, registering: false, phase: phase)
            capture(app, "Login\(phase)")

            let mode = app.buttons["auth.mode"]
            reveal(mode, in: app)
            XCTAssertEqual(mode.label, "Создать аккаунт")
            mode.tap()
            let registration = app.textFields["auth.name"]
            if !registration.waitForExistence(timeout: 5) || !email.exists || !email.isHittable {
                app.swipeDown()
            }
            XCTAssertTrue(registration.waitForExistence(timeout: 15), "\(phase): registration did not open")
            checkForm(app, registering: true, phase: phase)
            if phase == "Cold" { capture(app, "Register") }
            reveal(mode, in: app)
            XCTAssertEqual(mode.label, "Вернуться ко входу")

            #endif
            app.terminate()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 60),
                          "\(phase): previous process did not terminate")
            print("TWO_STAGE \(phase) launch screen verified and process stopped")
        }
    }

    @MainActor private func checkForm(_ app: XCUIApplication, registering: Bool, phase: String) {
        let email = app.textFields["auth.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 15), "\(phase): missing email field")
        let deadline = Date().addingTimeInterval(15)
        while !email.isHittable && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTAssertTrue(email.isHittable, "\(phase): email field is covered")
        XCTAssertTrue(email.isEnabled)
        #if TWO_LIVE_BETA
        let notice = registering
            ? "Аккаунт общий с only-two.ru. Подтвердите адрес в браузере и вернитесь сюда, чтобы войти."
            : "Войдите с аккаунтом only-two.ru. Изменения будут видны и в веб-версии."
        XCTAssertTrue(app.staticTexts[notice].waitForExistence(timeout: 10), "Missing shared account notice")
        #endif
        if registering {
            let name = app.textFields["auth.name"]
            XCTAssertTrue(name.exists && name.isEnabled, "\(phase): missing registration name field")
        }
        let password = app.secureTextFields["auth.password"]
        XCTAssertTrue(password.exists && password.isEnabled, "\(phase): missing password field")
        let submit = app.buttons["auth.submit"]
        XCTAssertTrue(submit.waitForExistence(timeout: 10), "\(phase): missing submit button")
        XCTAssertEqual(submit.label, registering ? "Зарегистрироваться" : "Войти")
        checkNoSetup(app)
        XCTAssertEqual(app.state, .runningForeground)
    }

    @MainActor private func reveal(_ mode: XCUIElement, in app: XCUIApplication) {
        // LazyVStack may not have created the last rows yet on a small phone.
        for _ in 0..<3 {
            if mode.exists && mode.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(mode.exists && mode.isEnabled && mode.isHittable, "Cannot switch sign-in mode")
        checkNoSetup(app)
    }

    @MainActor private func checkNoSetup(_ app: XCUIApplication) {
        let setup = NSPredicate(format:
            "identifier BEGINSWITH 'stage.setup.' OR identifier BEGINSWITH 'stage.basic.' OR " +
            "identifier == 'stage.privacy.cover' OR label CONTAINS[c] 'stage.only-two.ru' OR " +
            "label CONTAINS[c] 'Basic' OR label CONTAINS[c] 'стенд' OR label CONTAINS[c] 'код допуска' OR " +
            "label IN {'Участник A', 'Участник B', 'Backend и PWA'}")
        XCTAssertFalse(app.descendants(matching: .any).matching(setup).firstMatch.exists,
                       "Staging operator controls are visible")
    }

    @MainActor private func capture(_ app: XCUIApplication, _ phase: String) {
        let shot = XCTAttachment(data: app.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
        shot.name = "TWOStage\(phase).png"
        shot.lifetime = .keepAlways
        add(shot)
    }
}
#endif
