import XCTest

#if TWO_MOCK
final class SmokeTests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor private func capture(_ name: String) {
        let photo = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        photo.name = name
        photo.lifetime = .keepAlways
        add(photo)
    }

    @MainActor private func launch(_ flags: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(ru)", "-AppleLocale", "ru_RU"] + flags
        app.launch()
        XCTAssertTrue(app.textFields["auth.email"].waitForExistence(timeout: 20))
        return app
    }

    @MainActor private func signIn(_ app: XCUIApplication) {
        let email = app.textFields["auth.email"]
        email.tap()
        email.typeText("anna@example.invalid")
        let password = app.secureTextFields["auth.password"]
        password.tap()
        password.typeText("12345678\n")
    }

    @MainActor private func screens(_ theme: String) {
        let app = launch(["--" + theme])
        capture(theme + "-welcome")
        signIn(app)
        XCTAssertTrue(app.staticTexts["home.title"].waitForExistence(timeout: 15))
        capture(theme + "-home")
        let sections = [("Планы","calendar.picker","calendar"),("Фото","albums.title","albums"),
                        ("Коллекция","module.recipe","collection"),("Мы","profile.edit","profile")]
        for (tab, marker, filename) in sections {
            let button = app.tabBars.buttons[tab]
            XCTAssertTrue(button.waitForExistence(timeout: 6))
            button.tap()
            let content = app.descendants(matching: .any)[marker]
            XCTAssertTrue(content.waitForExistence(timeout: 10), tab)
            capture(theme + "-" + filename)
        }
        app.tabBars.buttons["Главная"].tap()
        XCTAssertTrue(app.staticTexts["home.title"].waitForExistence(timeout: 6))
        app.terminate()
    }

    @MainActor func testMainScreensInLightMode() { screens("light") }
    @MainActor func testMainScreensInDarkMode() { screens("dark") }

    @MainActor func testOfflineSignIn() {
        let app = launch(["--offline"])
        signIn(app)
        XCTAssertTrue(app.staticTexts["Проверьте интернет и повторите попытку."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        capture("offline")
    }
}
#endif
