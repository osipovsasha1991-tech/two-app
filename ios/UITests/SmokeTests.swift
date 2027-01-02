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

    @MainActor private func focus(_ field: XCUIElement, in app: XCUIApplication,
                                  file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(field.waitForExistence(timeout: 8) && field.isEnabled, "Input missing or disabled", file: file, line: line)
        field.tap()
        let keyboard = app.keyboards.firstMatch
        if !keyboard.waitForExistence(timeout: 2) {
            // A tap during a sheet or navigation transition may not acquire focus.
            // No text has been sent yet. Never repeat typing or a submission.
            print("TWO_FOCUS keyboard absent after initial tap")
            XCTAssertTrue(field.isHittable && field.isEnabled, "Input not reachable for keyboard retry", file: file, line: line)
            field.tap()
            XCTAssertTrue(keyboard.waitForExistence(timeout: 2), "Missing keyboard", file: file, line: line)
        }
    }

    @MainActor private func signIn(_ app: XCUIApplication, offline: Bool = false) {
        let email = app.textFields["auth.email"]
        focus(email, in: app)
        email.typeText("anna@example.invalid")
        XCTAssertEqual(email.value as? String, "anna@example.invalid")
        let password = app.secureTextFields["auth.password"]
        focus(password, in: app)
        password.typeText("12345678\n")
        // Auth completion and the requested destination are independent observations.
        if !offline {
            let signedIn = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: email)
            requireState(XCTWaiter.wait(for: [signedIn], timeout: 15) == .completed, app, "login-transition")
        }
    }

    @MainActor private func screens(_ theme: String) {
        let app = launch([])
        capture(theme + "-welcome")
        signIn(app)
        home(app)
        capture(theme + "-home")
        let sections = [("calendar","calendar.picker","calendar"),("memories","albums.title","albums"),
                        ("collection","module.recipe","collection"),("profile","profile.edit","profile")]
        for (tab, marker, filename) in sections {
            let button = app.buttons["space.tab." + tab]
            XCTAssertTrue(button.waitForExistence(timeout: 6))
            button.tap()
            // The gallery title is a static label. Avoid enumerating every
            // thumbnail in the scroll view to prove the match is unique.
            let content = marker == "albums.title"
                ? app.staticTexts.matching(identifier: marker).firstMatch
                : element(app, marker)
            XCTAssertTrue(content.waitForExistence(timeout: 10), tab)
            capture(theme + "-" + filename)
        }
        app.buttons["space.tab.home"].tap()
        XCTAssertTrue(app.staticTexts["home.title"].waitForExistence(timeout: 6))
        app.terminate()
    }

    @MainActor private func element(_ app: XCUIApplication, _ key: String) -> XCUIElement {
        if key == "chat.older" || key == "chat.latest" { return app.buttons.matching(identifier: key).firstMatch }
        if key.hasPrefix("module.") { return app.descendants(matching: .any)[key] }
        return app.descendants(matching: .any).matching(identifier: key).firstMatch
    }

    @MainActor private func tap(_ app: XCUIApplication, _ key: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        let control = element(app, key)
        _ = control.waitForExistence(timeout: 4)
        for _ in 0..<5 {
            if control.waitForExistence(timeout: 1), control.isHittable {
                // A partially visible final row can hit the floating tab bar at its centre.
                if key != "profile.settings" || control.frame.maxY <= app.buttons["space.tab.home"].frame.minY { break }
            }
            // Earlier messages are above the initial bottom-anchored viewport.
            if key == "share.shopping" || key == "chat.older" { app.swipeDown() }
            else { app.swipeUp() }
        }
        XCTAssertTrue(control.isHittable, "Control not reachable: \(key)", file: file, line: line)
        let frame = control.frame
        print("TWO_TARGET \(key) w=\(frame.width) h=\(frame.height)")
        if ["calendar.picker", "photo.edit", "album.new", "lists.manage"].contains(key) || key.hasPrefix("task.check.") || key.hasPrefix("shopping.toggle.") {
            // Accessibility reports fractional points on 3x displays.
            XCTAssertGreaterThanOrEqual(frame.width + 0.01, 44, key, file: file, line: line)
            XCTAssertGreaterThanOrEqual(frame.height + 0.01, 44, key, file: file, line: line)
        }
        control.tap()
    }

    // Resolve the button by visible label. The system menu's icon identifier may
    // change between snapshots. A scroll gesture here would dismiss the entire menu.
    @MainActor private func tapMenu(_ app:XCUIApplication,_ title:String,
                                    file:StaticString = #filePath,line:UInt = #line) {
        let button = app.buttons.matching(NSPredicate(format:"label == %@",title)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout:4),title,file:file,line:line)
        // The menu can expose a button while its collection cell still has no frame.
        // A hit test on an empty frame can itself raise an XCTest failure.
        // Consume a single valid hit test rather than re-querying the transient cell.
        let deadline = ProcessInfo.processInfo.systemUptime + 4
        repeat {
            if !button.frame.isEmpty && button.isHittable {
                button.tap()
                return
            }
            RunLoop.current.run(until:Date().addingTimeInterval(0.1))
        } while ProcessInfo.processInfo.systemUptime < deadline
        XCTFail("No actionable system menu item: " + title, file:file, line:line)
    }

    @MainActor private func home(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["home.title"].waitForExistence(timeout: 15))
        XCTAssertTrue(element(app,"home.days").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app,"home.days").label.contains("вместе"))
        let environment = app.staticTexts["home.environment"]
        XCTAssertTrue(environment.waitForExistence(timeout: 6))
        XCTAssertEqual(environment.label, "Демо")
        XCTAssertEqual(environment.value as? String, "Вечер")
        XCTAssertTrue(app.buttons["space.tab.home"].isHittable)
        let tab = app.buttons["space.tab.home"].frame
        print("TWO_TARGET tab.home w=\(tab.width) h=\(tab.height)")
    }

    @MainActor private func back(_ app: XCUIApplication) {
        let bar = app.navigationBars.firstMatch
        requireState(bar.waitForExistence(timeout: 5), app, "before-edge")
        let title = bar.identifier
        let previous = app.navigationBars[title]
        requireState(!title.isEmpty && previous.exists, app, "bar-" + title)
        // Start on the system edge, without a long press on the scroll view.
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.32))
            .withOffset(CGVector(dx: 1, dy: 0))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.32))
        print("TWO_GESTURE begin")
        start.press(forDuration: 0.01, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0)
        let popped = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: previous)
        requireState(XCTWaiter.wait(for: [popped], timeout: 5) == .completed, app, "edge-" + title)
        print("TWO_GESTURE pass")
    }

    @MainActor func testRegistrationValidationAndRecovery() {
        let app = launch(["--light"])
        tap(app,"auth.submit")
        XCTAssertTrue(element(app,"auth.status").waitForExistence(timeout: 4))
        XCTAssertEqual(element(app,"auth.status").label,"Введите email.")
        capture("validation")
        tap(app,"auth.mode")
        let name = app.textFields["auth.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        capture("registration")
        let email = app.textFields["auth.email"]
        focus(email, in: app)
        email.typeText("new@example.invalid")
        focus(name, in: app)
        name.typeText("Anna")
        let password = app.secureTextFields["auth.password"]
        focus(password, in: app)
        password.typeText("12345678\n")
        XCTAssertTrue(element(app,"auth.status").waitForExistence(timeout: 6))
        XCTAssertTrue(element(app,"auth.status").label.contains("письма не отправляются"))
        XCTAssertFalse(name.exists)
        tap(app,"auth.recover")
        capture("recovery")
        tap(app,"auth.submit")
        XCTAssertTrue(element(app,"auth.status").waitForExistence(timeout: 6))
        XCTAssertTrue(element(app,"auth.status").label.contains("письма не отправляются"))
    }

    @MainActor func testNewSpaceBackgroundSettingsAndLogout() {
        let app = launch(["--setup"])
        signIn(app)
        let field = app.textFields["setup.name"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        capture("setup")
        focus(field, in: app)
        field.typeText("Together")
        tap(app,"setup.create")
        home(app)
        app.buttons["space.tab.profile"].tap()
        tap(app,"profile.pair")
        XCTAssertTrue(app.textFields["pair.name"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.textFields["pair.name"].value as? String,"Together")
        capture("space")
        // SpringBoard stays in the foreground even if TWO passes through the
        // runningBackground state between two XCTest observations.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(springboard.wait(for: .runningForeground, timeout: 25))
        XCTAssertNotEqual(app.state, .notRunning)
        capture("background")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 25))
        XCTAssertTrue(app.textFields["pair.name"].waitForExistence(timeout: 15))
        XCTAssertEqual(app.textFields["pair.name"].value as? String, "Together")
        capture("space-restored")
        back(app)
        XCTAssertTrue(element(app,"profile.edit").waitForExistence(timeout: 6))
        tap(app,"profile.settings")
        XCTAssertTrue(element(app,"settings.version").waitForExistence(timeout: 6))
        if !element(app,"settings.logout").exists { app.swipeUp() }
        XCTAssertTrue(element(app,"settings.logout").waitForExistence(timeout: 6))
        capture("settings")
        tap(app,"settings.logout")
        XCTAssertTrue(app.textFields["auth.email"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["space.tab.home"].exists)
    }

    @MainActor func testCreateAndEditEvent() {
        let app = launch(["--light"])
        signIn(app)
        home(app)
        app.buttons["space.tab.calendar"].tap()
        tap(app,"calendar.picker")
        XCTAssertTrue(element(app,"month.done").waitForExistence(timeout: 6))
        capture("month")
        tap(app,"month.done")
        tap(app,"event.new")
        let name = app.textFields["event.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 6))
        requireState(name.isHittable,app,"new-event-field")
        name.tap()
        requireState(app.keyboards.firstMatch.waitForExistence(timeout: 8),app,"new-event-keyboard")
        name.typeText("Weekend")
        let finishedTyping = XCTNSPredicateExpectation(predicate:NSPredicate(format:"value == %@", "Weekend"),object:name)
        XCTAssertEqual(XCTWaiter.wait(for:[finishedTyping],timeout:4),.completed)
        XCTAssertEqual(name.value as? String, "Weekend")
        capture("event-keyboard")
        tap(app,"editor.done")
        let created = app.staticTexts["Weekend"]
        for _ in 0..<3 {
            if created.waitForExistence(timeout: 2), created.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(created.exists)
        tap(app,"event.more")
        tap(app,"event.edit")
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        XCTAssertEqual(name.value as? String, "Weekend")
        focus(name, in: app)
        name.typeText(" trip")
        tap(app,"editor.done")
        XCTAssertTrue(app.staticTexts["Weekend trip"].waitForExistence(timeout: 8))
        capture("event-updated")
        tap(app,"event.more")
        tap(app,"event.delete")
        let confirm = app.buttons["Удалить целиком"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 6))
        capture("event-confirm")
        tap(app,"event.cancelDeletion")
        let cancelled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: confirm)
        wait(for: [cancelled], timeout: 6)
        XCTAssertTrue(app.staticTexts["Weekend trip"].exists)
        tap(app,"event.more")
        tap(app,"event.delete")
        XCTAssertTrue(confirm.waitForExistence(timeout: 6))
        confirm.tap()
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"),
                                             object: app.staticTexts["Weekend trip"])
        wait(for: [gone], timeout: 10)
        app.swipeUp()
        XCTAssertTrue(element(app,"calendar.end").waitForExistence(timeout: 6))
        XCTAssertTrue(element(app,"calendar.end").isHittable)
        capture("calendar-bottom")
    }

    @MainActor func testGalleryListsTravelFinanceAndStackRestoration() {
        let app = launch(["--light"])
        signIn(app)
        home(app)
        app.buttons["space.tab.memories"].tap()
        tap(app,"album.1423b36b-b690-42ca-acdd-b7a3d8d719cf")
        XCTAssertTrue(app.navigationBars["Первые выходные"].waitForExistence(timeout: 8))
        capture("album-grid")
        tap(app,"photo.40e216bb-ded5-4591-8c89-d281bf6c4a4b")
        XCTAssertTrue(app.staticTexts["Утро у моря"].waitForExistence(timeout: 8))
        capture("photo-viewer")
        tap(app,"photo.edit")
        XCTAssertTrue(element(app,"editor.cancel").waitForExistence(timeout: 6))
        capture("photo-edit")
        tap(app,"editor.cancel")
        tap(app,"photo.close")
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.shopping")
        tap(app,"lists.manage")
        let name = app.textFields["lists.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 6))
        focus(name, in: app)
        name.typeText("Market")
        tap(app,"editor.done")
        tap(app,"lists.manage")
        XCTAssertTrue(app.buttons["Market"].waitForExistence(timeout: 5))
        capture("shopping-list")
        tap(app,"editor.cancel")
        back(app)
        tap(app,"module.trips")
        tap(app,"trip.79080b14-c30b-4a12-a153-e67c84fd1244")
        XCTAssertTrue(element(app,"trip.budget").waitForExistence(timeout: 8))
        capture("trip")
        app.swipeUp()
        capture("trip-items")
        app.swipeDown()
        tap(app,"trip.more")
        tap(app,"trip.budget")
        XCTAssertTrue(element(app,"finance.period").waitForExistence(timeout: 8))
        capture("finance")
        app.buttons["space.tab.memories"].tap()
        XCTAssertTrue(app.navigationBars["Первые выходные"].waitForExistence(timeout: 5))
        app.buttons["space.tab.collection"].tap()
        XCTAssertTrue(element(app,"finance.period").waitForExistence(timeout: 5))
    }

    @MainActor func testLoadingEmptyAndLargeText() {
        let app = launch(["--slow-home","--light","-UIPreferredContentSizeCategoryName","UICTContentSizeCategoryXXXL"])
        signIn(app)
        let skeleton = element(app, "loading")
        XCTAssertTrue(skeleton.waitForExistence(timeout: 8))
        XCTAssertEqual(skeleton.label, "Загрузка")
        capture("loading")
        // The slow-home fixture holds its first response through both AX queries and the screenshot.
        skeleton.tap()
        home(app)
        capture("large-text-home")
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.recipe")
        XCTAssertTrue(element(app,"entries.empty").waitForExistence(timeout: 6))
        capture("empty-recipes")
        tap(app,"entry.new")
        XCTAssertTrue(element(app,"editor.cancel").waitForExistence(timeout:6))
        let save = app.buttons["editor.done"]
        XCTAssertTrue(save.waitForExistence(timeout: 6))
        XCTAssertFalse(save.isEnabled)
        capture("large-text-form")
        tap(app,"editor.cancel")
    }

    @MainActor func testStoreScreens() {
        let app = launch(["--rich", "--light", "--chat", "--store-screens"])
        signIn(app)
        XCTAssertTrue(element(app, "home.days").waitForExistence(timeout:15))
        XCTAssertFalse(element(app, "home.environment").exists)
        XCTAssertTrue(element(app, "home.chat").waitForExistence(timeout: 8))
        for section in ["calendar", "memories", "collection", "profile"] {
            XCTAssertTrue(element(app, "space.tab." + section).waitForExistence(timeout: 8), section)
        }
        for module in ["shopping", "finance", "trips", "recipe"] {
            let shortcut = element(app, "home.shortcut." + module)
            XCTAssertTrue(shortcut.waitForExistence(timeout: 8) && shortcut.isHittable, module)
        }
        capture("store-home")
        app.buttons["space.tab.calendar"].tap()
        XCTAssertTrue(element(app,"calendar.picker").waitForExistence(timeout: 10))
        capture("store-calendar")
        app.buttons["space.tab.memories"].tap()
        XCTAssertTrue(element(app,"album.1423b36b-b690-42ca-acdd-b7a3d8d719cf").waitForExistence(timeout: 10))
        capture("store-albums")
        app.buttons["space.tab.collection"].tap()
        XCTAssertTrue(element(app,"module.shopping").waitForExistence(timeout: 10))
        capture("store-collection")
    }

    @MainActor func testPersonalContacts() {
        let app = launch(["--rich","--chat"])
        signIn(app)
        home(app)
        tap(app,"space.tab.profile")
        tap(app,"friends.open")
        XCTAssertTrue(element(app,"friends.add").waitForExistence(timeout:12))
        capture("friends-directory")
        let accept = app.buttons["Принять"].firstMatch
        XCTAssertTrue(accept.waitForExistence(timeout:5))
        accept.tap()
        let done = XCTNSPredicateExpectation(predicate:NSPredicate(format:"exists == false"),object:accept)
        wait(for:[done],timeout:12)
        app.buttons["Приватность"].firstMatch.tap()
        XCTAssertTrue(element(app,"friends.name").waitForExistence(timeout:6))
        capture("friends-privacy")
        app.buttons["Друзья"].firstMatch.tap()
        tap(app,"circles.open")
        tap(app,"circles.room.party")
        tap(app,"circle.answer.yes")
        let accepted = XCTNSPredicateExpectation(predicate:NSPredicate(format:"enabled == false AND label CONTAINS '✓'"),
                                                 object:element(app,"circle.answer.yes"))
        wait(for:[accepted],timeout:12)
        capture("circle-event")
    }

    @MainActor func testSpaceLayout() {
        let app = launch(["--rich","--chat","--light","--long-chat"])
        signIn(app)
        XCTAssertTrue(app.buttons["space.tab.home"].waitForExistence(timeout:15))
        capture("space-home")
        XCTAssertTrue(element(app, "space.tab.profile").isHittable)
        XCTAssertTrue(element(app, "home.shortcut.shopping").exists)
        let controls = ["space.tab.home", "space.tab.calendar", "home.chat",
                        "space.tab.memories", "space.tab.collection"]
        var end: CGFloat = 0
        for key in controls {
            let item = element(app,key)
            XCTAssertTrue(item.isHittable)
            XCTAssertGreaterThanOrEqual(item.frame.minX, end - 1)
            XCTAssertGreaterThanOrEqual(item.frame.height, 44)
            end = item.frame.maxX
        }
        tap(app,"home.background")
        let photo = app.buttons["Утро у моря"].firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout:10))
        photo.tap()
        let apply = app.buttons["Установить фон"].firstMatch
        XCTAssertTrue(apply.waitForExistence(timeout:5))
        capture("space-background")
        apply.tap()
        XCTAssertTrue(element(app,"home.background.saved").waitForExistence(timeout:8))
        tap(app,"space.tab.profile")
        XCTAssertTrue(element(app,"profile.edit").waitForExistence(timeout:8))
        capture("space-profile")
        tap(app,"home.chat")
        XCTAssertTrue(element(app,"chat.text").waitForExistence(timeout:15))
        capture("space-chat")
        let newest=app.staticTexts["Идея на выходные · 85"].firstMatch
        XCTAssertTrue(newest.waitForExistence(timeout:15),"Latest message missing on entry")
        let compose=element(app,"chat.text")
        let settled=Date().addingTimeInterval(6)
        while Date()<settled && (!newest.isHittable || newest.frame.maxY > compose.frame.minY+1) {
            RunLoop.current.run(until:Date().addingTimeInterval(0.1))
        }
        XCTAssertTrue(newest.isHittable,"Entry should show the latest message without scrolling")
        XCTAssertLessThanOrEqual(newest.frame.maxY,compose.frame.minY+1)
        tap(app,"chat.older")
        let input = element(app,"chat.text")
        focus(input,in:app)
        let keyboard = app.keyboards.firstMatch
        capture("space-keyboard")
        let latest = app.staticTexts["Идея на выходные · 85"].firstMatch
        XCTAssertTrue(latest.waitForExistence(timeout:15), "Latest message missing after history load")
        let deadline = Date().addingTimeInterval(8)
        while Date() < deadline {
            if input.isHittable && latest.isHittable && latest.frame.maxY <= input.frame.minY + 1 &&
                input.frame.maxY <= keyboard.frame.minY + 1 { break }
            RunLoop.current.run(until:Date().addingTimeInterval(0.1))
        }
        XCTAssertTrue(latest.isHittable, "Last message obscured by composer")
        XCTAssertLessThanOrEqual(latest.frame.maxY,input.frame.minY + 1)
        XCTAssertLessThanOrEqual(input.frame.maxY,keyboard.frame.minY + 1)
        let latestButton = element(app,"chat.latest")
        for _ in 0..<3 {
            let start = app.coordinate(withNormalizedOffset:CGVector(dx:0.48,dy:0.24))
            let finish = app.coordinate(withNormalizedOffset:CGVector(dx:0.48,dy:0.50))
            start.press(forDuration:0.05,thenDragTo:finish)
            if latestButton.waitForExistence(timeout:3) && !latest.isHittable { break }
        }
        capture("space-above")
        XCTAssertFalse(latest.isHittable)
        XCTAssertTrue(latestButton.isHittable)
        latestButton.tap()
        let endWait = Date().addingTimeInterval(8)
        while !latest.isHittable && Date() < endWait { RunLoop.current.run(until:Date().addingTimeInterval(0.1)) }
        capture("space-latest")
        XCTAssertTrue(latest.isHittable)
        if !keyboard.exists { focus(input,in:app) }
        let keyboardTop = keyboard.frame.minY
        for line in ["Привет", "Как дела"] {
            // No extra tap to restore focus between consecutive sends.
            input.typeText(line)
            tap(app,"chat.send")
            let bubble = app.staticTexts[line].firstMatch
            XCTAssertTrue(bubble.waitForExistence(timeout:8))
            XCTAssertTrue(keyboard.exists)
            XCTAssertTrue(input.isEnabled)
            XCTAssertEqual(keyboard.frame.minY,keyboardTop,accuracy:2)
            XCTAssertLessThanOrEqual(input.frame.maxY,keyboard.frame.minY + 1)
        }
    }

    @MainActor func testMainScreensInLightMode() { screens("light") }
    @MainActor func testMainScreensKeepLightUnderSystemAppearance() { screens("system") }

    @MainActor func testProfileAccessAndReconnection() {
        let app = launch([])
        signIn(app)
        home(app)
        app.buttons["space.tab.profile"].tap()
        tap(app,"profile.edit")
        XCTAssertTrue(element(app,"editor.cancel").waitForExistence(timeout: 6))
        capture("profile-form")
        tap(app,"editor.cancel")
        for (marker, title) in [("preferences","Предпочтения"),("wishes","Желания"),("dates","Памятные даты")] {
            tap(app,"profile." + marker)
            XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 8))
            capture(marker)
            if marker == "wishes" {
                let partner = app.segmentedControls.buttons["Партнёра"]
                XCTAssertTrue(partner.waitForExistence(timeout: 8))
                partner.tap()
                tap(app,"wish.surprise")
                XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == %@", "Отменить сюрприз")).firstMatch.waitForExistence(timeout: 8))
                capture("surprise")
                tap(app,"wish.surprise")
                XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == %@", "Запланировать сюрприз")).firstMatch.waitForExistence(timeout: 8))
            }
            back(app)
        }
        tap(app,"profile.settings")
        tap(app,"settings.privacy")
        XCTAssertTrue(app.navigationBars["Конфиденциальность"].waitForExistence(timeout: 8))
        capture("privacy")
        back(app)
        tap(app,"settings.password")
        XCTAssertTrue(element(app,"editor.cancel").waitForExistence(timeout: 6))
        capture("password")
        tap(app,"editor.cancel")
        tap(app,"mock.network")
        XCTAssertTrue(element(app,"offline").waitForExistence(timeout: 8))
        capture("no-network")
        tap(app,"mock.network")
        let online = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element(app,"offline"))
        wait(for: [online], timeout: 10)
        tap(app,"settings.deletion")
        XCTAssertTrue(app.buttons["Закрыть"].waitForExistence(timeout: 8))
        capture("deletion")
    }

    @MainActor func testFortySharedAlbumPhotos() {
        let app = launch(["--gallery-forty"])
        signIn(app)
        home(app)
        app.buttons["space.tab.memories"].tap()
        tap(app,"album.1423b36b-b690-42ca-acdd-b7a3d8d719cf")
        tap(app,"photos.add")
        XCTAssertTrue(app.staticTexts["Выбрано · 40"].waitForExistence(timeout:8))
        let permission = app.switches["photos.consent"]
        XCTAssertTrue(permission.waitForExistence(timeout:5))
        XCTAssertEqual(permission.value as? String,"1")
        capture("gallery-options")
        tap(app,"photos.uploadBackground")
        XCTAssertFalse(app.buttons["Показать и загрузить"].exists)
        let closed = XCTNSPredicateExpectation(predicate:NSPredicate(format:"exists == false"),
                                               object:element(app,"editor.cancel"))
        wait(for:[closed],timeout:35)
        XCTAssertFalse(app.alerts["TWO"].exists)
        let banner = element(app,"offline")
        XCTAssertTrue(banner.waitForExistence(timeout:5))
        let add = element(app,"photos.add")
        XCTAssertTrue(add.isHittable)
        XCTAssertLessThanOrEqual(banner.frame.maxY,add.frame.minY + 1)
        capture("gallery-sync")
        banner.tap()
        XCTAssertTrue(app.navigationBars["Синхронизация"].waitForExistence(timeout:5))
        app.buttons["Готово"].firstMatch.tap()
        let finished = XCTNSPredicateExpectation(predicate:NSPredicate(format:"exists == false"),object:banner)
        wait(for:[finished],timeout:40)
        let more = element(app,"photos.next")
        for _ in 0..<4 {
            if more.waitForExistence(timeout:2) { break }
            app.swipeUp()
        }
        XCTAssertTrue(more.exists)
        capture("gallery-forty")
    }

    @MainActor func testInboxAlbumAndUploadConsent() {
        let app = launch([])
        signIn(app)
        home(app)
        tap(app,"home.inbox")
        XCTAssertTrue(element(app,"inbox.settings").waitForExistence(timeout: 8))
        capture("inbox")
        tap(app,"inbox.all")
        XCTAssertTrue(app.descendants(matching:.any).matching(NSPredicate(format:"label CONTAINS 'Прочитано'")).firstMatch.waitForExistence(timeout:8))
        XCTAssertFalse(element(app,"inbox.all").exists)
        capture("inbox-read")
        tap(app,"inbox.settings")
        XCTAssertTrue(element(app,"editor.cancel").waitForExistence(timeout: 6))
        capture("inbox-form")
        tap(app,"editor.cancel")
        app.buttons["space.tab.memories"].tap()
        tap(app,"photos.add")
        XCTAssertTrue(element(app,"editor.cancel").waitForExistence(timeout: 6))
        let submit = element(app,"editor.save")
        if !submit.exists { app.swipeUp() }
        XCTAssertTrue(submit.waitForExistence(timeout: 5))
        XCTAssertFalse(submit.isEnabled)
        capture("upload")
        tap(app,"editor.cancel")
        tap(app,"album.new")
        let name = app.textFields["album.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 6))
        focus(name, in: app)
        name.typeText("Trip")
        capture("album-form")
        tap(app,"editor.done")
        let album = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Trip'")).firstMatch
        XCTAssertTrue(album.waitForExistence(timeout: 8))
        album.tap()
        XCTAssertTrue(app.navigationBars["Trip"].waitForExistence(timeout: 8))
        capture("album-empty")
    }

    @MainActor func testCompactPacking() {
        let app = launch(["--rich"])
        signIn(app)
        home(app)
        tap(app, "home.shortcut.trips")
        tap(app, "trip.79080b14-c30b-4a12-a153-e67c84fd1244")
        let packing = element(app, "trip.part.packing")
        XCTAssertTrue(packing.waitForExistence(timeout: 8))
        if !packing.isHittable { app.swipeUp() }
        packing.tap()
        let box = element(app, "trip.toggle.bag")
        XCTAssertTrue(box.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(box.frame.height, 44)
        let second = element(app, "trip.toggle.bag2")
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        XCTAssertLessThan(abs(second.frame.midY - box.frame.midY), 70)
        capture("compact-packing")
        tap(app, "trip.toggle.bag2")
        XCTAssertTrue(app.staticTexts["Собрано 2 из 2"].waitForExistence(timeout: 8))
        let input = element(app, "trip.quick")
        focus(input, in: app)
        input.typeText("Book\n")
        XCTAssertTrue(app.staticTexts["Собрано 2 из 3"].waitForExistence(timeout: 8))
    }

    @MainActor func testHomeBudgetAndFinanceOverview() {
        let app = launch(["--rich"])
        signIn(app)
        home(app)
        let keys = [
            "home.days", "home.shortcut.finance", "home.event.0b4b12b1-e0f3-490c-ac72-739198c24a34",
            "home.finance.plan",
        ]
        let rows = keys.map { element(app, $0) }
        for item in rows { XCTAssertTrue(item.waitForExistence(timeout: 8)) }
        for (top, bottom) in zip(rows, rows.dropFirst()) { XCTAssertLessThan(top.frame.midY, bottom.frame.midY) }
        XCTAssertGreaterThanOrEqual(rows[3].frame.height, 44)
        XCTAssertLessThan(rows[3].frame.height, 70)
        capture("today-compact-finance")
        tap(app, "home.finance.next")
        XCTAssertTrue(element(app, "finance.record").waitForExistence(timeout: 6))
        tap(app, "finance.record")
        XCTAssertTrue(element(app, "expense.amount").waitForExistence(timeout: 6))
        capture("expense-from-plan")
        tap(app, "editor.cancel")
        app.buttons["Закрыть"].firstMatch.tap()
        tap(app, "home.finance.plan")
        XCTAssertTrue(element(app, "finance.breakdown").waitForExistence(timeout: 6))
        capture("finance-overview")
        tap(app, "finance.paid.0")
        let undo = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Отменить отметку'")).firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 8))
        tap(app, "finance.paid.0")
        app.swipeDown()
        tap(app, "finance.personal")
        XCTAssertTrue(app.staticTexts["Личный план видите только вы"].waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "finance.quick").exists)
        tap(app, "finance.shared")
        XCTAssertTrue(element(app, "finance.quick").waitForExistence(timeout: 5))
        tap(app, "finance.visibility")
        XCTAssertEqual(element(app, "finance.breakdown").value as? String, "•••")
        tap(app, "finance.visibility")
        tap(app, "finance.days")
        XCTAssertTrue(app.staticTexts["В начале месяца"].waitForExistence(timeout: 6))
    }

    @MainActor func testCurrencyGroupsAndCollectionEnd() {
        let app = launch(["--rich"])
        signIn(app)
        home(app)
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.finance")
        XCTAssertTrue(element(app, "finance.breakdown").waitForExistence(timeout: 8))
        tap(app, "finance.report")
        XCTAssertTrue(element(app,"finance.total").waitForExistence(timeout: 8))
        XCTAssertTrue(element(app,"finance.total").label.contains("EUR"))
        capture("finance-filled")
        app.swipeUp()
        capture("finance-history")
        tap(app,"finance.new")
        tap(app,"expense.new")
        XCTAssertTrue(element(app,"expense.amount").waitForExistence(timeout: 8))
        capture("expense")
        tap(app,"editor.cancel")
        back(app)
        back(app)
        tap(app,"collection.end")
        app.swipeUp()
        capture("collection-bottom")
    }

    @MainActor func testRecipeAndSecondPhotoPage() {
        let app = launch(["--rich","--library"])
        signIn(app)
        home(app)
        app.swipeUp()
        capture("home-bottom")
        app.swipeUp()
        capture("home-more")
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.recipe")
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 8))
        capture("recipe")
        tap(app,"entry.new")
        XCTAssertTrue(element(app,"editor.cancel").waitForExistence(timeout: 8))
        capture("recipe-form")
        tap(app,"editor.cancel")
        app.buttons["space.tab.memories"].tap()
        tap(app,"photos.next")
        let last = element(app,"photo.13396836-bfe3-4767-aa44-8dcdb6449028")
        for _ in 0..<4 {
            if last.waitForExistence(timeout: 2), last.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(last.isHittable)
        capture("gallery-end")
        last.tap()
        XCTAssertTrue(app.staticTexts["Открытка 30"].waitForExistence(timeout: 8))
    }


    @MainActor private func requireState(_ condition: Bool, _ app: XCUIApplication, _ phase: String,
                                         file: StaticString = #filePath, line: UInt = #line) {
        if !condition {
            capture("failure-" + phase)
        }
        XCTAssertTrue(condition, phase, file:file, line:line)
    }

    @MainActor func testProfileDismissalCycles() {
        let app = launch([])
        signIn(app)
        home(app)
        app.buttons["space.tab.profile"].tap()
        let count = app.frame.width >= 430 ? 20 : 6
        for index in 1...count {
            let action = index.isMultiple(of:2) ? "editor.done" : "editor.cancel"
            let phase = "\(index)-\(action)"
            print("TWO_PROFILE begin \(phase) width=\(app.frame.width)")
            let edit = element(app,"profile.edit")
            requireState(edit.waitForExistence(timeout:8) && edit.isHittable,app,"root-" + phase)
            edit.tap()
            let close = element(app,action)
            requireState(close.waitForExistence(timeout:6) && close.isHittable,app,"edit-" + phase)
            close.tap()
            // Observe the completed transition as a whole within the same 8 + 4 s budget.
            let cancel = element(app,"editor.cancel")
            let button = element(app,"profile.preferences")
            let gone = XCTNSPredicateExpectation(predicate:NSPredicate(format:"exists == false"),object:cancel)
            let root = XCTNSPredicateExpectation(predicate:NSPredicate(format:"exists == true"),object:button)
            let result = XCTWaiter.wait(for:[gone,root],timeout:12)
            requireState(result == .completed && !cancel.exists,app,"dismiss-" + phase)
            requireState(button.exists && button.isHittable,app,"link-" + phase)
            let frame = button.frame
            requireState(frame.width >= 44 && frame.height >= 44,app,"target-" + phase)
            let start = ProcessInfo.processInfo.systemUptime
            button.tap()
            let bar = app.navigationBars["Предпочтения"]
            requireState(bar.waitForExistence(timeout:8),app,"navigation-" + phase)
            requireState(element(app,"preferences.owner").waitForExistence(timeout:6),app,"content-" + phase)
            let elapsed = Int(1000 * (ProcessInfo.processInfo.systemUptime - start))
            if index == 1 {
                let partner = app.segmentedControls.buttons["От партнёра"]
                XCTAssertTrue(partner.waitForExistence(timeout:5))
                partner.tap()
                XCTAssertTrue(app.descendants(matching:.any).matching(NSPredicate(format:"label CONTAINS 'Полевые цветы'")).firstMatch.waitForExistence(timeout:6))
                capture("preferences-partner")
            }
            bar.buttons.firstMatch.tap()
            requireState(edit.waitForExistence(timeout:8) && edit.isHittable,app,"return-" + phase)
            print("TWO_PROFILE pass \(phase) ms=\(elapsed) target=\(frame.width)x\(frame.height)")
        }
    }

    @MainActor func testShoppingAndTaskStatusChanges() {
        let app = launch(["--rich"])
        signIn(app)
        home(app)
        capture("home-summary")
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.shopping")
        tap(app,"shopping.list.market")
        let total = element(app,"shopping.total")
        XCTAssertTrue(total.waitForExistence(timeout:8))
        XCTAssertTrue(total.label.contains("EUR") && total.label.contains("RUB"))
        capture("shopping-filled")
        tap(app,"shopping.toggle.pear")
        let changed = app.descendants(matching:.any).matching(NSPredicate(format:"label CONTAINS 'Куплено 2 из 3'")).firstMatch
        XCTAssertTrue(changed.waitForExistence(timeout:8))
        capture("shopping-purchased")
        tap(app,"shopping.toggle.pear")
        XCTAssertTrue(app.descendants(matching:.any).matching(NSPredicate(format:"label CONTAINS 'Куплено 1 из 3'")).firstMatch.waitForExistence(timeout:8))
        back(app)
        back(app)
        tap(app,"module.task")
        let overdue = element(app,"tasks.late")
        XCTAssertTrue(overdue.waitForExistence(timeout:8))
        XCTAssertTrue(overdue.label.contains("1"))
        capture("task-status")
        tap(app,"task.check.0")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format:"label == 'Просрочено · 0'")).firstMatch.waitForExistence(timeout:8))
        capture("task-completed")
    }

    @MainActor func testAlbumPhotoLinkWaitsForLogin() {
        let app = launch(["--open-album-photo"])
        XCTAssertFalse(element(app,"photo.close").exists)
        signIn(app)
        let close = app.buttons["photo.close"].firstMatch
        requireState(close.waitForExistence(timeout: 15) && close.isHittable, app, "linked-photo")
        XCTAssertTrue(app.staticTexts["Утро у моря"].waitForExistence(timeout:8))
        tap(app,"photo.close")
        XCTAssertTrue(app.navigationBars["Первые выходные"].waitForExistence(timeout:8))
        XCTAssertTrue(app.buttons["space.tab.memories"].isSelected)
    }

    @MainActor func testHabitProgressGoalAndReading() {
        let app = launch(["--rich"])
        signIn(app)
        home(app)
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.goal")
        XCTAssertTrue(app.staticTexts["40 %"].waitForExistence(timeout:8))
        capture("goal-progress")
        back(app)
        tap(app,"module.habit")
        XCTAssertTrue(element(app,"habit.toggle").waitForExistence(timeout:8))
        tap(app,"habit.toggle")
        let updated = app.buttons.matching(NSPredicate(format:"label CONTAINS 'Снять отметку'")).firstMatch
        XCTAssertTrue(updated.waitForExistence(timeout:8))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format:"label CONTAINS 'Серия · 5'")).firstMatch.waitForExistence(timeout:5))
        capture("habit-streak")
        back(app)
        tap(app,"module.media")
        XCTAssertTrue(app.staticTexts["В процессе"].waitForExistence(timeout:8))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format:"label CONTAINS 'Оценок · 1'")).firstMatch.waitForExistence(timeout:5))
        capture("media-ratings")
    }

    @MainActor private func sample(_ name: String, _ trial: Int, _ work: () -> Void) {
        let epoch = Date().timeIntervalSince1970
        let start = ProcessInfo.processInfo.systemUptime
        work()
        let elapsed = Int(1000 * (ProcessInfo.processInfo.systemUptime - start))
        print("TWO_PERF phase=\(name) trial=\(trial) ms=\(elapsed) epoch=\(Int(epoch * 1000))")
    }

    @MainActor func testLaunchTabsAndPhotoMemorySamples() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages","(ru)","-AppleLocale","ru_RU","--rich","--library"]
        for trial in 1...3 {
            sample("interactive",trial) {
                app.launch()
                let email = app.textFields["auth.email"]
                XCTAssertTrue(email.waitForExistence(timeout:20) && email.isHittable)
            }
            signIn(app)
            home(app)
            sample("tabs",trial) {
                for (title,key) in [("calendar","calendar.picker"),("collection","module.recipe"),("profile","profile.edit"),("memories","albums.title")] {
                    app.buttons["space.tab." + title].tap()
                    XCTAssertTrue(element(app,key).waitForExistence(timeout:8))
                }
            }
            sample("scroll",trial) {
                app.swipeUp()
                app.swipeUp()
                app.swipeDown()
                app.swipeDown()
            }
            sample("viewer",trial) {
                tap(app,"photo.40e216bb-ded5-4591-8c89-d281bf6c4a4b")
                XCTAssertTrue(app.staticTexts["Утро у моря"].waitForExistence(timeout:8))
                app.swipeLeft()
                XCTAssertTrue(element(app,"photo.close").isHittable)
                tap(app,"photo.close")
            }
            sample("after",trial) {
                XCTAssertTrue(app.buttons["space.tab.home"].waitForExistence(timeout:8))
                app.buttons["space.tab.home"].tap()
                home(app)
            }
            app.terminate()
        }
    }


    @MainActor func testLongPhotoSession() {
        let app = launch(["--rich","--library","--memory-session"])
        func mark(_ phase: String, _ cycle: Int) {
            print("TWO_MEMORY phase=\(phase) cycle=\(cycle) epoch=\(Int(Date().timeIntervalSince1970 * 1000))")
        }
        signIn(app)
        home(app)
        app.buttons["space.tab.memories"].tap()
        let first = "photo.40e216bb-ded5-4591-8c89-d281bf6c4a4b"
        let second = "photo.13396836-bfe3-4767-aa44-8dcdb6449000"
        let third = "photo.13396836-bfe3-4767-aa44-8dcdb6449001"
        let ids = [first, second, third]
        let titles = ["Утро у моря", "Горы в дымке", "Тёплый вечер", "Белый парус"]
        requireState(element(app,first).waitForExistence(timeout:8),app,"memory-library")
        // Fixed sampling windows for ps, never used to satisfy an assertion.
        func sampleIdle() { Thread.sleep(forTimeInterval: 3) }
        mark("baseline",0)
        sampleIdle()
        for cycle in 1...30 {
            let slot = cycle <= 10 ? 0 : (cycle - 1) % ids.count
            let key = "memory-\(cycle)"
            mark("open",cycle)
            let tile = app.buttons[ids[slot]].firstMatch
            requireState(tile.isHittable,app,key + "-tile")
            tile.tap()
            let raster = app.images["viewer.raster"].firstMatch
            let from = app.staticTexts[titles[slot]]
            requireState(from.waitForExistence(timeout:8) && raster.waitForExistence(timeout:8),app,key + "-open")
            // Start the drag inside the image. Confirm the page actually changed.
            raster.swipeLeft()
            let next = app.staticTexts[titles[slot+1]]
            requireState(next.waitForExistence(timeout:8) && raster.waitForExistence(timeout:8),app,key + "-page")
            mark("page",cycle)
            let original = raster.frame
            raster.pinch(withScale: 1.8, velocity: 2)
            // XCUI already synchronizes pinch with idle. Check geometry and the
            // delegate's percentage instead of racing two AX polls in a predicate.
            let enlarged = raster.frame
            let scale = Int((raster.value as? String ?? "").replacingOccurrences(of:"%",with:"")) ?? 0
            requireState(scale > 100 && original.width > 0 && enlarged.width > original.width &&
                         enlarged.height > original.height,app,key + "-scale")
            print("TWO_ZOOM cycle=\(cycle) percent=\(scale)")
            mark("zoom",cycle)
            if [1,15,30].contains(cycle) { capture(key) }
            app.buttons["photo.close"].firstMatch.tap()
            requireState(app.buttons["space.tab.memories"].waitForExistence(timeout:8) &&
                         tile.isHittable && !raster.exists,app,key + "-close")
            mark("closed",cycle)
            if [1,10,15,20,30].contains(cycle) { sampleIdle() }
        }
        app.buttons["space.tab.home"].tap()
        home(app)
        sampleIdle()
        mark("home",30)
        app.buttons["space.tab.profile"].tap()
        tap(app,"profile.settings")
        tap(app,"settings.logout")
        let email = app.textFields["auth.email"]
        requireState(email.waitForExistence(timeout:10),app,"memory-logout")
        sampleIdle()
        mark("logout",30)
        focus(email, in: app)
        email.typeText("guest@example.invalid")
        let password = app.secureTextFields["auth.password"]
        focus(password, in: app)
        password.typeText("12345678\n")
        requireState(element(app,"setup.name").waitForExistence(timeout:10),app,"memory-guest")
        XCTAssertFalse(element(app,first).exists)
        XCTAssertFalse(app.buttons["space.tab.home"].exists)
        sampleIdle()
        mark("guest",30)
    }

    @MainActor func testShoppingMasterEditorAndCard() {
        let app = launch(["--rich","--chat","--withdraw"])
        signIn(app); home(app)
        let list = "shopping.list.9a20500e-e910-433d-a993-cfa8a2183567"
        let bread = "d61ea473-00fe-43a8-88e7-25402d350000"
        tap(app,list)
        capture("51-shopping-detail")
        tap(app,"product.edit."+bread)
        let quantity = element(app,"product.quantity")
        XCTAssertTrue(quantity.waitForExistence(timeout:6))
        capture("51-product-form")
        focus(quantity, in: app)
        quantity.typeText("2")
        tap(app,"editor.done")
        tap(app,"shopping.toggle."+bread)
        let progress = NSPredicate(format:"label CONTAINS 'Куплено 1 из 3'")
        XCTAssertTrue(app.descendants(matching:.any).matching(progress).firstMatch.waitForExistence(timeout:8))
        tap(app,"share.shopping")
        XCTAssertTrue(element(app,"card.send").waitForExistence(timeout:6))
        capture("51-share-preview")
        tap(app,"card.send")
        XCTAssertTrue(element(app,"share.shopping").waitForExistence(timeout:6))
        back(app)
        XCTAssertTrue(element(app,list).waitForExistence(timeout:6))
        capture("51-home-lists")
        tap(app,"home.chat")
        let card = element(app,"chat.card.shopping")
        XCTAssertTrue(card.waitForExistence(timeout:8))
        XCTAssertTrue(card.label.contains("Куплено 1 из 3"))
        capture("51-chat-progress")
        tap(app,"chat.card.shopping")
        tap(app,"shopping.toggle."+bread)
        XCTAssertTrue(app.descendants(matching:.any).matching(NSPredicate(format:"label CONTAINS 'Куплено 0 из 3'")).firstMatch.waitForExistence(timeout:8))
        back(app)
        XCTAssertTrue(card.waitForExistence(timeout:8))
        tap(app,"chat.menu")
        tapMenu(app,"Отозвать список")
        XCTAssertTrue(app.staticTexts["Объект больше недоступен"].waitForExistence(timeout:8))
        XCTAssertFalse(card.exists)
        capture("51-revoked")
        back(app)
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.shopping")
        XCTAssertTrue(element(app,"shopping.list.market").waitForExistence(timeout:6))
        XCTAssertFalse(element(app,list).exists)
    }

    @MainActor func testLongChatSearchAndAttachments() {
        let app = launch(["--chat","--long-chat","--chat-file","--open-chat"])
        signIn(app)
        XCTAssertTrue(element(app, "chat.menu").waitForExistence(timeout: 6))
        let field = element(app,"chat.text")
        XCTAssertTrue(field.waitForExistence(timeout:15))
        capture("51-chat-long")
        tap(app,"chat.menu"); tapMenu(app,"Поиск")
        let input = element(app,"chat.query")
        XCTAssertTrue(input.waitForExistence(timeout:6))
        focus(input, in: app)
        input.typeText("рассвет")
        tap(app,"chat.find")
        for _ in 0..<2 { tap(app,"Искать дальше") }
        tap(app,"Предлагаю встретить рассвет")
        let first = app.staticTexts["Предлагаю встретить рассвет"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout:8))
        first.press(forDuration:1)
        tapMenu(app,"Ответить")
        tap(app,"chat.plus"); tapMenu(app,"Тестовый файл")
        focus(field, in: app)
        field.typeText("Парк")
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(field.waitForExistence(timeout:10))
        XCTAssertTrue((field.value as? String)?.contains("Парк") == true)
        capture("51-chat-draft")
        tap(app,"chat.send")
        XCTAssertTrue(element(app,"chat.file").waitForExistence(timeout:10))
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format:"label == %@", "Парк")).count,1)
        app.staticTexts["Парк"].firstMatch.press(forDuration:1)
        tapMenu(app,"Реакция")
        let green = app.buttons["chat.react.💚"]
        XCTAssertTrue(green.waitForExistence(timeout: 6))
        XCTAssertTrue(green.isHittable)
        XCTAssertGreaterThanOrEqual(green.frame.height + 0.01, 44)
        XCTAssertGreaterThanOrEqual(green.frame.width + 0.01, 44)
        green.tap()
        let reaction = element(app, "chat.reaction")
        XCTAssertTrue(reaction.waitForExistence(timeout: 8))
        XCTAssertEqual(reaction.label, "💚")
        capture("51-chat-reply")
        for _ in 0..<3 {
            back(app)
            tap(app,"home.chat")
            XCTAssertTrue(element(app,"chat.file").waitForExistence(timeout:10))
        }
    }

    @MainActor func testFromTwoPickerAndBack() {
        let app = launch(["--chat","--rich"])
        signIn(app); home(app)
        tap(app,"home.chat")
        tap(app,"chat.plus")
        tapMenu(app,"Из TWO")
        let query = app.textFields["card.query"]
        XCTAssertTrue(element(app, "card.results").waitForExistence(timeout: 8))
        focus(query, in: app)
        query.typeText("Для дома")
        XCTAssertEqual(query.value as? String, "Для дома")
        tap(app,"Найти")
        tap(app,"card.option.shopping")
        let note = element(app,"card.comment")
        XCTAssertTrue(note.waitForExistence(timeout:6))
        focus(note, in: app); note.typeText("Завтра")
        tap(app,"card.send")
        XCTAssertTrue(app.staticTexts["Завтра"].waitForExistence(timeout:10))
        tap(app,"chat.card.shopping")
        XCTAssertTrue(element(app,"share.shopping").waitForExistence(timeout:8))
        capture("51-shopping-list")
        back(app)
        XCTAssertTrue(app.staticTexts["Завтра"].waitForExistence(timeout:8))
    }

    @MainActor func testCalendarCivilAndHomeAction() {
        let app = launch(["--civil"])
        signIn(app)
        let label = element(app,"calendar.civil")
        XCTAssertTrue(label.waitForExistence(timeout:15))
        capture("51-working-saturday")
        XCTAssertTrue(label.label.localizedCaseInsensitiveContains("рабоч"),label.label)
        tap(app,"calendar.day.2027-02-22")
        capture("51-transferred")
        XCTAssertTrue(label.label.hasPrefix("Перенесённый выходной"),label.label)
        app.buttons["space.tab.home"].tap()
        home(app)
        tap(app,"home.event.0b4b12b1-e0f3-490c-ac72-739198c24a34")
        XCTAssertTrue(element(app,"event.more").waitForExistence(timeout:8))
        capture("51-event-from-home")
    }

    @MainActor func testSelectedDayAfterBackgroundAndEdge() {
        let app = launch(["--civil"])
        signIn(app)
        let label = element(app, "calendar.civil")
        let day = element(app, "calendar.day.2027-02-22")
        XCTAssertTrue(label.waitForExistence(timeout: 15))
        tap(app, "calendar.day.2027-02-22")
        XCTAssertTrue(day.isSelected)
        XCTAssertTrue(label.label.hasPrefix("Перенесённый выходной"))

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(springboard.wait(for: .runningForeground, timeout: 25))
        XCTAssertNotEqual(app.state, .notRunning)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 25))
        XCTAssertTrue(day.waitForExistence(timeout: 8) && day.isSelected)
        tap(app, "calendar.end")
        XCTAssertTrue(app.navigationBars["В планах"].waitForExistence(timeout: 8))
        back(app)
        XCTAssertTrue(app.buttons["space.tab.calendar"].isSelected)
        app.swipeDown()
        XCTAssertTrue(day.waitForExistence(timeout: 8) && day.isSelected)
        XCTAssertTrue(label.label.hasPrefix("Перенесённый выходной"))
        capture("53-calendar-restored")
    }

    @MainActor func testMessageSettingsAndDenial() {
        let app = launch(["--chat","--denied"])
        signIn(app); home(app)
        capture("51-denied-home")
        tap(app,"push.dismiss")
        XCTAssertFalse(element(app,"push.dismiss").exists)
        tap(app,"home.inbox"); tap(app,"inbox.settings")
        let toggle = app.switches["inbox.messages"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout:4))
        if !toggle.isHittable { app.swipeUp() }
        XCTAssertTrue(toggle.isHittable)
        XCTAssertEqual(toggle.value as? String,"1")
        // SwiftUI Form reports the whole row as the switch. Touch the actual control.
        toggle.coordinate(withNormalizedOffset:CGVector(dx:0.9,dy:0.5)).tap()
        XCTAssertEqual(toggle.value as? String,"0")
        capture("51-notice-categories")
        XCTAssertFalse(element(app,"push.restore").exists)
        XCTAssertTrue(element(app,"push.enable").exists)
        let status = element(app,"push.permission")
        if !status.isHittable { app.swipeDown() }
        XCTAssertTrue(status.waitForExistence(timeout:6))
        capture("51-notice-denial")
        tap(app,"editor.done")
        tap(app,"inbox.settings")
        let setting = app.switches["inbox.messages"].firstMatch
        XCTAssertTrue(setting.waitForExistence(timeout:8))
        XCTAssertEqual(setting.value as? String,"0")
    }

    @MainActor func testEmptyShopping() {
        let app = launch([])
        signIn(app); home(app)
        app.buttons["space.tab.collection"].tap()
        tap(app,"module.shopping")
        XCTAssertTrue(app.staticTexts["Первый список"].waitForExistence(timeout:8))
        capture("51-shopping-empty")
    }

    @MainActor func testOfflineSignIn() {
        let app = launch(["--offline"])
        signIn(app, offline: true)
        XCTAssertTrue(app.staticTexts["Проверьте интернет и повторите попытку."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["space.tab.home"].exists)
        capture("offline")
    }
}
#endif
