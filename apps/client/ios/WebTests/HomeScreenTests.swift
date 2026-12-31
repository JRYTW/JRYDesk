import XCTest

/// Puts the demo page on the home screen like a person would, opens it there and goes through what it can do.
/// Needs `npx vite` in apps/client. Every step leaves a picture; what a step cannot find goes to the log as "MISSING".
@MainActor
final class HomeScreenTests: XCTestCase {
    private let page = "http://localhost:5199/demo/?lang=zh-Hant&hosts=9&signedin"
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    private let web = XCUIApplication(bundleIdentifier: "com.apple.webapp")
    private static var step = 0

    override func setUp() async throws { continueAfterFailure = true }

    func testHomeScreen() {
        XCUIDevice.shared.appearance = .dark
        if !springboard.icons["JRYDesk"].waitForExistence(timeout: 5) { install(page) }
        open("JRYDesk")
        keep("home")
        tap("設定")
        sheet("settings")
        tap("關閉")
        keep("after-settings")
        tap("設定")
        for (row, name) in [("外觀", "look"), ("同步電腦清單", "sync"), ("手勢一覽", "help")] {
            tap(row)
            sheet(name)
            tap("關閉")
            tap("設定")
        }
        tap("關閉")
        tap("林小雨", exactly: false)
        sheet("account")
        tap("關閉")
        tap("書房電腦 的選項")
        sheet("host")
        tap("關閉")
        web.swipeUp()
        keep("scrolled")
        web.swipeDown()
        keep("scrolled-back")
    }

    func testRemote() { remote("JRYDesk") }

    /// An icon that was put on the home screen when the page still reached below the clock.
    func testBefore() {
        if !springboard.icons["Before"].waitForExistence(timeout: 5) { install("\(page)&icon=Before") }
        open("Before")
        keep("before-home")
        tap("設定")
        sheet("before-settings")
        tap("外觀")
        tap("淺色")
        keep("before-light")
        tap("關閉")
        keep("before-after")
        web.swipeUp()
        keep("before-scrolled")
        web.swipeDown()
        wait(3) // A tap on a list that still glides only stops it.
        tap("掃描 QR code")
        allow()
        keep("before-scan", after: 4)
        tap("關閉")
        keep("before-after-scan")
        remote("Before")
        keep("before-left")
    }

    private func remote(_ icon: String) {
        open(icon)
        tap("書房電腦", exactly: false)
        keep("password")
        tap("請對方接受")
        keep("asking", after: 0.4)
        wait(6)
        keep("remote")
        if web.buttons["跳過"].exists { tap("跳過") }
        wait(1)
        keep("remote-later")
        tap("打開選單", exactly: false)
        keep("fan")
        tap("更多，打開完整面板", or: "更多")
        keep("panel")
        for (tile, name) in [("動作", "actions"), ("輸入模式", "pointer"), ("螢幕", "display"), ("畫質", "quality"), ("剪貼簿", "clipboard"), ("檔案", "files"), ("聊天", "chat"), ("連線資訊", "stats")] {
            tap(tile, exactly: false)
            _ = web.buttons["返回"].waitForExistence(timeout: 10)
            keep("panel-\(name)")
            tap("返回")
        }
        tap("關閉")
        for time in ["", "-again"] {
            tap("打開選單", exactly: false)
            tap("鍵盤", exactly: false)
            wait(1)
            keep("keyboard\(time)")
            wait(3)
            keep("keyboard\(time)-settled")
            tap("收起鍵盤", or: "隱藏鍵盤")
        }
        keep("keyboard-gone")
        XCUIDevice.shared.orientation = .landscapeLeft
        wait(1.5)
        keep("landscape")
        XCUIDevice.shared.orientation = .portrait
        wait(1.5)
        keep("portrait-again")
        XCUIDevice.shared.press(.home)
        wait(2)
        web.activate()
        keep("came-back", after: 2)
        tap("打開選單", exactly: false)
        tap("更多，打開完整面板", or: "更多")
        tap("中斷連線", exactly: false)
        tap("中斷", exactly: false)
        keep("left", after: 2)
    }

    func testScan() {
        XCUIDevice.shared.appearance = .dark
        open("JRYDesk")
        tap("掃描 QR code")
        allow()
        keep("scan", after: 5)
        tap("關閉")
        keep("after-scan")
        web.swipeUp()
        keep("after-scan-scrolled", after: 3)
        XCUIDevice.shared.press(.home)
        wait(2)
        web.activate()
        keep("after-scan-back", after: 3)
    }

    /// Somebody who has just signed in with a code: the greeting, the account and the way to AirPlay.
    func testPaid() {
        XCUIDevice.shared.appearance = .dark
        open("Paid")
        for i in 1...4 { keep("greeting-\(i)", after: 0.5) }
        tap("開始使用")
        keep("paid-home")
        tap("林小雨", exactly: false)
        sheet("paid-account")
        tap("登出")
        keep("paid-question")
        tap("取消")
        tap("關閉")
        web.swipeUp()
        wait(3)
        tap("AirPlay", exactly: false)
        keep("paid-airplay")
        tap("關閉")
        web.swipeDown()
        wait(3)
        tap("書房電腦", exactly: false)
        tap("請對方接受")
        keep("paid-asking", after: 0.4)
    }

    /// The same page without what keeps the top edge clear: shows that these pictures would show a blur if there were one.
    func testWithoutEdge() {
        if !springboard.icons["Control"].waitForExistence(timeout: 5) { install("\(page)&edge=off&icon=Control") }
        open("Control")
        keep("control-home")
        web.swipeUp()
        keep("control-scrolled")
        tap("設定")
        tap("關閉")
        keep("control-after")
    }

    // MARK: Steps

    private func install(_ url: String) {
        // The first start of Safari forgets what it was opened with.
        safari.terminate()
        for i in 0..<3 where i == 0 || !safari.webViews.buttons["設定"].exists {
            XCUIDevice.shared.system.open(URL(string: url)!)
            _ = safari.wait(for: .runningForeground, timeout: 60)
            _ = safari.webViews.buttons["設定"].waitForExistence(timeout: 20)
        }
        for name in ["Continue", "Not Now", "Close"] where safari.buttons[name].exists { safari.buttons[name].tap() }
        keep("safari")
        let ways: [[String]] = [["Share"], ["MoreMenuButton", "More", "PageFormatMenuButton"]]
        if !press(safari, ways[0], 3) {
            press(safari, ways[1], 5)
            keep("safari-more")
            press(safari, ways[0], 5)
        }
        wait(2)
        keep("safari-share")
        if !press(safari, ["Add to Home Screen"], 3) {
            press(safari, ["View More", "More"], 2)
            for _ in 0..<4 where !safari.descendants(matching: .any)["Add to Home Screen"].firstMatch.isHittable { safari.swipeUp() }
            press(safari, ["Add to Home Screen"], 5)
        }
        wait(2)
        keep("safari-add")
        press(safari, ["Add"], 5)
        wait(3)
    }

    private func open(_ name: String) {
        let icon = springboard.icons[name].firstMatch
        // A simulator that has just started lays its icons out late, and drops the first tap now and then.
        for _ in 0..<6 {
            web.terminate()
            XCUIDevice.shared.press(.home)
            wait(3)
            for _ in 0..<4 where !(icon.exists && icon.isHittable) { springboard.swipeLeft(); wait(2) }
            guard icon.exists, icon.isHittable else { continue }
            icon.tap()
            if web.wait(for: .runningForeground, timeout: 30), web.buttons["設定"].waitForExistence(timeout: 90) { break }
        }
        if web.state != .runningForeground { return say("MISSING page, state \(web.state.rawValue), icon \(icon.exists)") }
        wait(1)
    }

    @discardableResult
    private func press(_ app: XCUIApplication, _ names: [String], _ timeout: TimeInterval) -> Bool {
        let any = app.descendants(matching: .any).matching(NSPredicate(format: "identifier IN %@ OR label IN %@", names, names))
        let end = Date().addingTimeInterval(timeout)
        repeat {
            let here = any.allElementsBoundByIndex.filter { $0.isHittable }
            for name in names {
                if let e = here.last(where: { $0.exists && ($0.identifier == name || $0.label == name) }) {
                    e.tap()
                    return true
                }
            }
            wait(0.5)
        } while Date() < end
        say("MISSING \(names)")
        return false
    }

    /// Something of the page, by what a screen reader says.
    private func tap(_ name: String, or other: String? = nil, exactly: Bool = true) {
        // A button that opens something is of another kind than a plain one.
        let kinds = "elementType IN {1, 9, 10, 14, 16, 40, 41} AND NOT (label ENDSWITH '的選項' AND %@ == NO) AND "
        let format = kinds + (exactly ? "label IN %@" : "label CONTAINS %@")
        let what: any CVarArg = exactly ? ([name, other ?? name] as NSArray) : (name as NSString)
        let found = web.descendants(matching: .any).matching(NSPredicate(format: format, NSNumber(value: exactly), what))
        guard found.firstMatch.waitForExistence(timeout: 4) else {
            let near = web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", name)).allElementsBoundByIndex.prefix(3)
            return say("MISSING \(name) at step \(Self.step) \(near.map { "\($0.elementType.rawValue) \($0.label.prefix(40))" })")
        }
        let e = found.allElementsBoundByIndex.last { $0.isHittable } ?? found.firstMatch
        if e.isHittable { e.tap() } else {
            say("NOT IN REACH \(name) \(e.frame)")
            e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        wait(0.3)
    }

    private func sheet(_ name: String) {
        if !web.buttons["關閉"].waitForExistence(timeout: 15) { say("MISSING sheet \(name)") }
        keep("sheet-\(name)")
    }

    /// The question about the camera, whoever asks it.
    private func allow() {
        for _ in 0..<8 {
            for app in [web, springboard] {
                if let b = ["Allow", "允許", "OK"].map({ app.buttons[$0] }).first(where: { $0.exists }) { return b.tap() }
            }
            wait(0.5)
        }
        say("MISSING question about the camera")
    }

    private func keep(_ name: String, after seconds: TimeInterval = 0.9) {
        wait(seconds)
        Self.step += 1
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = String(format: "%02d-%@", Self.step, name)
        picture.lifetime = .keepAlways
        add(picture)
    }

    private func wait(_ seconds: TimeInterval) { Thread.sleep(forTimeInterval: seconds) }
    private func say(_ text: String) { print("WEB \(text)") }
}
