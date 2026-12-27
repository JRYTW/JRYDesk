import XCTest

/// Opens every screen with made-up data and keeps a picture of it.
final class ScreenshotTests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    // MARK: Pictures

    @MainActor
    func testHome() {
        capture("home", dark: [false, true]) { $0.buttons["scan"] }
        capture("empty") { $0.buttons["scan"] }
        capture("offline") { $0.buttons["scan"] }
        capture("updateOffer") { $0.buttons["update-slip"] }
    }

    /// Every palette, the largest letters and high contrast.
    @MainActor
    func testLooks() {
        for colours in ["ocean", "graphite", "terracotta", "plum"] {
            capture("home", as: "look-" + colours, dark: [false, true], with: ["-demoColours", colours]) { $0.buttons["scan"] }
        }
        capture("home", as: "look-large", with: ["-demoSize", "150"]) { $0.buttons["scan"] }
        capture("panel", as: "look-contrast", dark: [false, true], with: ["-demoContrast", "YES"]) { $0.buttons["panel-close"] }
    }

    /// The words of the other languages come from the dictionaries of all clients.
    @MainActor
    func testLanguages() {
        for language in ["en", "ja", "zh-Hans"] {
            capture("settings", as: "language-" + language, with: ["-demoLanguage", language]) { $0.buttons["page-done"] }
        }
    }

    @MainActor
    func testSettings() {
        capture("settings", dark: [false, true]) { $0.buttons["page-done"] }
        for screen in ["account", "look"] {
            capture(screen, dark: [false, true]) { $0.buttons["page-done"] }
        }
        for screen in ["signedOut", "update", "hostSheet", "sync", "syncOn", "syncJoin", "recordings"] {
            capture(screen) { $0.buttons["page-done"] }
        }
    }

    @MainActor
    func testConnect() {
        capture("connect", dark: [false, true]) { $0.buttons["login"] }
        capture("code") { $0.buttons["submit-code"] }
        capture("failed") { $0.buttons["wake"] }
        capture("timeLimit") { $0.buttons["enter-licence"] }
        for screen in ["waiting", "waking", "starting"] {
            capture(screen) { $0.buttons["connect-back"] }
        }
    }

    @MainActor
    func testRemote() {
        capture("remote") { $0.buttons["open-panel"] }
        capture("status") { $0.buttons["chip-record"] }
        capture("lock") { $0.buttons["hint-sas"] }
        capture("toasts") { $0.buttons["列印"] }
        capture("board") { $0.buttons["board-done"] }
        capture("mouse") { $0.buttons["mouse-done"] }
        capture("reconnecting") { $0.buttons["立即重試"] }
        capture("keyboard") { $0.buttons["hide-keyboard"] }
        for screen in ["fanRight", "fanLeft", "confirm"] {
            capture(screen) { $0.buttons["leaf-disconnect"] }
        }
    }

    @MainActor
    func testPanel() {
        capture("panel", dark: [false, true]) { $0.buttons["panel-close"] }
        for screen in ["limited", "actions", "pointer", "display", "quality", "files", "chat", "clipboard", "offer", "privacy", "tunnel", "stats"] {
            capture(screen) { $0.buttons["panel-close"] }
        }
        capture("browser") { $0.buttons["web-done"] }
        capture("help") { $0.buttons["help-tutorial"] }
    }

    @MainActor
    func testTutorialSteps() {
        let app = launch("tutorial", dark: false)
        let next = app.buttons["tutorial-next"]
        XCTAssertTrue(next.waitForExistence(timeout: 30))
        for step in 1...7 {
            for landscape in [false, true] {
                turn(landscape)
                // The paper hand starts half a second after the step and stops in the middle of what it shows.
                Thread.sleep(forTimeInterval: 2)
                keepPicture("tutorial-\(step)-\(landscape ? "landscape" : "portrait")-light")
            }
            // Nobody did anything, so no step may have been counted or passed over.
            XCTAssertEqual(next.label, "略過這步", "step \(step)")
            next.tap()
        }
        XCTAssertTrue(app.buttons["tutorial-done"].waitForExistence(timeout: 10))
        turn(false)
        Thread.sleep(forTimeInterval: 1.2)
        keepPicture("tutorial-end-portrait-light")
        app.buttons["tutorial-done"].tap()
        XCTAssertTrue(app.buttons["scan"].waitForExistence(timeout: 10))
    }

    // MARK: Behaviour

    @MainActor
    func testFanOpensPanel() {
        let app = launch("remote", dark: false)
        let palm = app.buttons["open-panel"]
        XCTAssertTrue(palm.waitForExistence(timeout: 30))
        palm.tap()
        let leaf = app.buttons["leaf-keyboard"]
        XCTAssertTrue(leaf.waitForExistence(timeout: 10))
        // The same button is "more" while the fan is open.
        Thread.sleep(forTimeInterval: 0.6)
        palm.tap()
        let close = app.buttons["panel-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        XCTAssertTrue(leaf.waitForNonExistence(within: 10))
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(within: 10))
    }

    @MainActor
    func testSwipeFromEdgeOpensFan() {
        let app = launch("remote", dark: false)
        XCTAssertTrue(app.buttons["open-panel"].waitForExistence(timeout: 30))
        for edge in [0.0, 0.999] {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: edge, dy: 0.5))
            start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
            let leaf = app.buttons["leaf-keyboard"]
            XCTAssertTrue(leaf.waitForExistence(timeout: 10), "no fan from edge \(edge)")
            Thread.sleep(forTimeInterval: 0.6)
            // Anywhere beside the leaves closes it.
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
            XCTAssertTrue(leaf.waitForNonExistence(within: 10))
        }
    }

    @MainActor
    func testDisconnectAsksFirst() {
        let app = launch("remote", dark: false)
        XCTAssertTrue(app.buttons["open-panel"].waitForExistence(timeout: 30))
        app.buttons["open-panel"].tap()
        let leaf = app.buttons["leaf-disconnect"]
        XCTAssertTrue(leaf.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 0.6)
        let before = leaf.label
        leaf.tap()
        let asked = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@", before), object: leaf)
        XCTAssertEqual(XCTWaiter().wait(for: [asked], timeout: 2), .completed)
        // Nobody confirmed, so it turns back.
        let back = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", before), object: leaf)
        XCTAssertEqual(XCTWaiter().wait(for: [back], timeout: 8), .completed)
    }

    /// The rest of the settings, and the pages behind them.
    @MainActor
    func testSettingsLeadToTheirPages() {
        let app = launch("settings", dark: false)
        XCTAssertTrue(app.buttons["page-done"].waitForExistence(timeout: 30))
        for (row, name) in [("open-account", "帳戶"), ("open-look", "外觀"), ("open-recordings", "錄影"), ("open-book", "用同步碼同步")] {
            let button = app.buttons[row]
            for _ in 0..<6 where !(button.exists && button.isHittable) { app.swipeUp() }
            keepPicture("settings-\(row)")
            button.tap()
            let title = app.navigationBars[name]
            XCTAssertTrue(title.waitForExistence(timeout: 10), row)
            title.buttons["page-done"].tap()
            XCTAssertTrue(title.waitForNonExistence(within: 10))
        }
    }

    /// The server is not among the settings until the version was tapped seven times.
    @MainActor
    func testVersionOpensDeveloperSettings() {
        let app = launch("settings", dark: false)
        XCTAssertTrue(app.buttons["page-done"].waitForExistence(timeout: 30))
        let version = app.descendants(matching: .any)["version"].firstMatch
        for _ in 0..<6 where !(version.exists && version.isHittable) { app.swipeUp() }
        let server = app.textFields["server"]
        XCTAssertFalse(server.exists)
        for _ in 0..<7 { version.tap() }
        for _ in 0..<6 where !(server.exists && server.isHittable) { app.swipeUp() }
        XCTAssertTrue(server.exists)
        keepPicture("settings-developer")
        let off = app.buttons["developer-off"]
        for _ in 0..<6 where !(off.exists && off.isHittable) { app.swipeUp() }
        off.tap()
        XCTAssertTrue(server.waitForNonExistence(within: 10))
    }

    /// Drawing replaces the menu, and gives it back.
    @MainActor
    func testWhiteboardTakesOverThePicture() {
        let app = launch("panel", dark: false)
        let tile = app.buttons["tile-board"]
        XCTAssertTrue(tile.waitForExistence(timeout: 30))
        tile.tap()
        let done = app.buttons["board-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["open-panel"].exists)
        app.buttons["藍色"].tap()
        XCTAssertTrue(app.buttons["藍色"].isSelected)
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
        middle.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)))
        done.tap()
        XCTAssertTrue(app.buttons["open-panel"].waitForExistence(timeout: 10))
    }

    /// A real tap on the paper desktop has to count, and lead to the next step.
    @MainActor
    func testTutorialAcceptsATap() {
        let app = launch("tutorial", dark: false, step: 1)
        let title = app.staticTexts["tutorial-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        let before = title.label
        Thread.sleep(forTimeInterval: 2)
        let stage = app.descendants(matching: .any)["practice-stage"]
        XCTAssertTrue(stage.waitForExistence(timeout: 10))
        stage.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let moved = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@", before), object: title)
        XCTAssertEqual(XCTWaiter().wait(for: [moved], timeout: 10), .completed)
    }

    // MARK: Helpers

    @MainActor
    private func capture(
        _ screen: String, as name: String? = nil, dark modes: [Bool] = [false], with wishes: [String] = [], _ landmark: (XCUIApplication) -> XCUIElement
    ) {
        for dark in modes {
            let app = launch(screen, dark: dark, wishes: wishes)
            for landscape in [false, true] {
                turn(landscape)
                XCTAssertTrue(landmark(app).waitForExistence(timeout: 30), "\(screen) did not appear")
                // A fresh simulator introduces swipe typing on top of the keyboard.
                let introduction = app.buttons["Continue"]
                if screen == "keyboard", introduction.waitForExistence(timeout: 3) { introduction.tap() }
                // Rotation and sheets are animated, and there is nothing to wait for at their end.
                Thread.sleep(forTimeInterval: 1.2)
                keepPicture("\(name ?? screen)-\(landscape ? "landscape" : "portrait")-\(dark ? "dark" : "light")")
            }
            app.terminate()
        }
    }

    @MainActor
    private func turn(_ landscape: Bool) {
        XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
    }

    @MainActor
    private func keepPicture(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    @MainActor
    private func launch(_ screen: String, dark: Bool, step: Int = 0, wishes: [String] = []) -> XCUIApplication {
        turn(false)
        let app = XCUIApplication()
        app.launchArguments = [
            "-demo", screen,
            "-demoStep", String(step),
            "-demoDark", dark ? "YES" : "NO",
            "-AppleLanguages", "(zh-Hant)",
            "-AppleLocale", "zh_TW",
        ] + wishes
        app.launch()
        return app
    }
}

private extension XCUIElement {
    @MainActor
    func waitForNonExistence(within seconds: TimeInterval) -> Bool {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: self)
        return XCTWaiter().wait(for: [gone], timeout: seconds) == .completed
    }
}
