#if DEBUG
import JRYDeskCore
import UIKit

/// Screens with made-up data and no network, for screenshots: launch with `-demo <name>`.
enum DemoScreen: String {
    case home, empty, offline, updateOffer, settings, update, hostSheet, sync, syncOn, syncJoin, recordings, account, signedOut, look
    case connect, code, waiting, waking, starting, failed, timeLimit
    case remote, fanRight, fanLeft, confirm, keyboard, reconnecting, status, lock, board, mouse, toasts
    case panel, limited, actions, pointer, display, quality, files, chat, clipboard, offer, privacy, tunnel, browser, stats, help
    /// With `-demoStep 0...6`.
    case tutorial

    static var requested: DemoScreen? {
        UserDefaults.standard.string(forKey: "demo").flatMap(DemoScreen.init(rawValue:))
    }

    static var step: PracticeDesk.Step {
        PracticeDesk.Step(rawValue: UserDefaults.standard.integer(forKey: "demoStep")) ?? .move
    }
}

@MainActor
struct DemoData {
    var state = SessionState()
    var files = FilesState()
    var hosts: [KnownHost] = []
    var prefs = Prefs()
    var serverStatus = ServerStatus.online
    var update = UpdateState.unknown
    var book = BookState()
    var tunnel = TunnelState()
    var account = AccountState()
    var online: [String: Bool] = ["482915037": true, "731204886": false, "265590413": true]
    var updateOffer: String?

    static let videos = [
        SavedVideo(url: URL(fileURLWithPath: "/書房電腦 2026-12-22 14.32.08.mp4"), at: .now, size: 48_234_496),
        SavedVideo(url: URL(fileURLWithPath: "/OFFICE-PC-04 2026-12-19 09.05.41.mp4"), at: .now, size: 7_340_032),
    ]
    static let stats = LinkStats(rttMs: 9, fps: 58, kbps: 6400, width: 1920, height: 1080, codec: "H264", relayed: false, lan: true, decoder: "VideoToolbox", hardware: true)

    init(_ screen: DemoScreen) {
        prefs.helpSeen = true
        prefs.server = try? ServerAddress("https://desk.example.com")
        // `-demoColours plum`, `-demoSize 150`, `-demoContrast YES`, `-demoLanguage en`
        let wishes = UserDefaults.standard
        prefs.look.colours = wishes.string(forKey: "demoColours").flatMap(Look.Colours.init(rawValue:)) ?? .ember
        prefs.look.size = wishes.integer(forKey: "demoSize") > 0 ? wishes.integer(forKey: "demoSize") : 100
        prefs.look.contrast = wishes.bool(forKey: "demoContrast")
        prefs.look.language = wishes.string(forKey: "demoLanguage") ?? "system"
        hosts = Self.hosts
        account.info = AccountInfo(signIn: true, limits: true)
        if screen != .signedOut, screen != .timeLimit { showAccount() }
        switch screen {
        case .home, .settings, .tutorial, .hostSheet, .sync, .syncJoin, .recordings, .account, .signedOut, .look:
            break
        case .updateOffer:
            updateOffer = Self.release.label
        case .timeLimit:
            showLogin(.ended)
            state.error = .byeTimeLimit
        case .syncOn:
            book.key = "ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567"
            book.link = "jrydesk-sync:https://desk.example.com#ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567"
            book.at = Date().timeIntervalSince1970 * 1000 - 90_000
        case .empty:
            hosts = []
            prefs.server = nil
            serverStatus = .unset
        case .offline:
            serverStatus = .offline
        case .update:
            update = .available(Self.release)
        case .connect:
            showLogin(.auth)
            state.error = .authWrongCredentials
        case .code:
            showLogin(.code)
            state.error = .wrongCode
        case .waiting:
            showLogin(.pending)
        case .waking:
            showLogin(.waking)
            state.wakeUntil = Date().timeIntervalSince1970 * 1000 + 74_000
        case .starting:
            showLogin(.starting)
        case .failed:
            showLogin(.ended)
            state.error = .signalHostOffline
        case .remote, .fanRight, .fanLeft, .confirm, .keyboard, .board, .mouse, .panel, .actions, .pointer, .display, .quality, .chat,
             .clipboard, .privacy, .help:
            showSession()
        case .files:
            showSession()
            showFiles()
        case .limited:
            // A computer with version 2.0 that keeps most things to itself.
            showSession()
            state.features = []
            state.verified = false
            state.permissions = Permissions(input: true, clipboard: false, files: false, audio: true, system: false)
        case .status:
            showSession()
            showPeople()
            state.verified = false
            state.unstable = true
            state.privacy = true
            state.recordingSince = Date().timeIntervalSince1970 * 1000 - 754_000
        case .stats:
            showSession()
            showPeople()
            state.limitUntil = Date().timeIntervalSince1970 * 1000 + 754_000
        case .lock:
            showSession()
            state.desk = DeskState(place: .lock, service: true)
        case .toasts:
            showSession()
            showToasts()
        case .offer:
            showSession()
            let items = [OfferItem(rel: "十二月", size: 0, dir: true), OfferItem(rel: "十二月/年度預算表.xlsx", size: 1_204_551, dir: false)]
            state.clip.offer = ClipState.Offered(offer: Offer(id: "o1", kind: .files, name: "十二月", size: 1_204_551, items: items), step: .there)
        case .tunnel, .browser:
            showSession()
            showTunnels()
        case .reconnecting:
            showSession()
            state.phase = .reconnecting
        }
    }

    /// As if the computers had sent their backgrounds; one has not yet.
    static func cover(_ hostId: String) -> UIImage? {
        let colors: [String: [UInt32]] = [
            "482915037": [0x0A2A6E, 0x2F7DE1, 0x9AD4FF], "731204886": [0x3B0F4F, 0xB2456E, 0xFFB27A], "265590413": [0x0F2E2A, 0x2E7D6B, 0xC7E8B5],
        ]
        guard let stops = colors[hostId]?.map({ Palette.rgb($0).cgColor }) else { return nil }
        let size = CGSize(width: 640, height: 400)
        return UIGraphicsImageRenderer(size: size).image { image in
            guard let ramp = CGGradient(colorsSpace: nil, colors: stops as CFArray, locations: nil) else { return }
            image.cgContext.drawLinearGradient(ramp, start: .zero, end: CGPoint(x: size.width, y: size.height), options: [])
        }
    }

    private static let release = UpdateInfo.Release(
        version: "3.1.0",
        build: "42",
        notes: ["連線更快，網路切換時不會中斷。", "扇形選單可以從左右邊緣拉出來。"],
        minOS: "16.0",
        ipa: UpdateFile(file: "JRYDesk-3.1.0.ipa", size: 9_437_184, sha256: String(repeating: "0", count: 64))
    )

    private mutating func showAccount() {
        let until = Int(Date().timeIntervalSince1970 * 1000) + 20 * 86_400_000
        let badge = String(repeating: "A", count: 40) + "." + String(repeating: "A", count: 86)
        account.me = Me(json: """
        {"account":{"id":"1","name":"王小明","email":"ming@example.com","picture":null,"plan":"paid","until":\(until)},\
        "licence":{"hint":"7KQ2P","plan":"paid","until":\(until)},"plan":"paid","until":\(until),"badge":"\(badge)","book":null}
        """)
        let now = Date().timeIntervalSince1970 * 1000
        account.devices = [
            AccountDevice(id: "a", name: "我的 iPhone", kind: .ios, hostId: nil, online: true, seenAt: now, current: true),
            AccountDevice(id: "b", name: "書房電腦", kind: .windows, hostId: "482915037", online: true, seenAt: now, current: false),
            AccountDevice(id: "c", name: "Chrome", kind: .web, hostId: nil, online: false, seenAt: now - 260_000_000, current: false),
        ]
    }

    private mutating func showLogin(_ phase: Phase) {
        state.phase = phase
        state.hostId = "482915037"
        state.hostName = "書房電腦"
        state.methods = [.password, .token, .prompt]
    }

    private static var hosts: [KnownHost] {
        let now = Date().timeIntervalSince1970 * 1000
        let server = try? ServerAddress("https://desk.example.com")
        return [
            KnownHost(id: "482915037", name: "DESKTOP-7Q2", alias: "書房電腦", favorite: true, lastAt: now - 300_000, server: server,
                      wake: WakeInfo(macs: ["02:00:00:00:00:01"], broadcasts: ["192.168.1.255"], key: "demo")),
            KnownHost(id: "731204886", name: "客廳媒體主機", lastAt: now - 7_200_000, server: server),
            KnownHost(id: "265590413", name: "OFFICE-PC-04", lastAt: now - 260_000_000, server: server),
            KnownHost(id: "915482037", name: "工作室筆電", favorite: true, lastAt: now - 430_000_000, server: server),
        ]
    }

    private mutating func showSession() {
        let now = Date().timeIntervalSince1970 * 1000
        state.phase = .connected
        state.hostId = "482915037"
        state.hostName = "書房電腦"
        state.verified = true
        state.features = Set(Feature.allCases)
        state.permissions = .all
        state.quality = .auto
        state.desk = DeskState(place: .user, service: true)
        state.displays = [
            DisplayInfo(id: "1", name: "螢幕 1", width: 1920, height: 1080, primary: true),
            DisplayInfo(id: "2", name: "螢幕 2", width: 2560, height: 1440, primary: false),
        ]
        state.activeDisplayId = "1"
        state.audio = true
        state.rttMs = 9
        state.chat = [
            ChatItem(id: 1, mine: false, text: "報表放在桌面的「十二月」資料夾。", at: now - 120_000),
            ChatItem(id: 2, mine: true, text: "好，我現在下載。", at: now - 60_000),
        ]
        state.unread = 2
    }

    private mutating func showPeople() {
        state.you = "a"
        state.people = [
            Person(id: "a", name: "我的 iPhone", input: true, recording: false),
            Person(id: "b", name: "阿明的筆電", input: false, recording: true),
        ]
    }

    private mutating func showToasts() {
        state.toasts = [
            Toast(id: 1, text: "電腦複製了一張圖片", copy: nil, actions: [ToastAction("取回") {}], stay: false, key: nil),
            Toast(
                id: 2, text: "電腦印出了「年度預算表」", copy: nil,
                actions: [ToastAction("列印") {}, ToastAction("儲存") {}], stay: true, key: nil
            ),
        ]
        files.transfers = [
            Transfer(id: 7, kind: .download, purpose: .clip, name: "產品展示影片.mp4", size: 734_003_200, done: 312_475_648, state: .active),
        ]
    }

    private mutating func showTunnels() {
        let web = TunnelRule(id: "web", localPort: 8080, host: "localhost", port: 80)
        let desktop = TunnelRule(id: "rdp", localPort: 13389, host: "192.168.1.20", port: 3389)
        tunnel.rules = [web, desktop]
        tunnel.states = [web.id: .on, desktop.id: .on]
        tunnel.open = [web.id: 2]
        tunnel.problems = [desktop.id: .refused]
    }

    private mutating func showFiles() {
        let day = Date().timeIntervalSince1970 * 1000 - 86_400_000
        let folder = "C:\\Users\\user\\Documents"
        let entries = [
            FileEntry(name: "十二月", path: folder + "\\十二月", kind: .dir, size: 0, modified: day),
            FileEntry(name: "相片", path: folder + "\\相片", kind: .dir, size: 0, modified: day),
            FileEntry(name: "會議紀錄.docx", path: folder + "\\會議紀錄.docx", kind: .file, size: 48_213, modified: day),
            FileEntry(name: "年度預算表.xlsx", path: folder + "\\年度預算表.xlsx", kind: .file, size: 1_204_551, modified: day),
            FileEntry(name: "產品展示影片.mp4", path: folder + "\\產品展示影片.mp4", kind: .file, size: 734_003_200, modified: day),
        ]
        files.listing = Listing(path: folder, parent: "C:\\Users\\user", entries: entries, truncated: false)
        files.transfers = [
            Transfer(
                id: 3, kind: .download, name: "相片", size: 734_003_200, done: 312_475_648, state: .active,
                folder: Transfer.Folder(done: 41, total: 120)
            ),
            Transfer(id: 2, kind: .upload, name: "簡報.key", size: 88_080_384, done: 31_457_280, state: .failed, error: .disconnected, canRetry: true),
            Transfer(
                id: 1, kind: .download, name: "會議紀錄.docx", size: 48_213, done: 48_213, state: .finished,
                files: [URL(fileURLWithPath: "/會議紀錄.docx")]
            ),
        ]
    }
}

/// Stands in for the video: a plain desktop with two windows, 16:9.
final class DemoDesktopView: UIView {
    init() {
        super.init(frame: .zero)
        backgroundColor = Palette.rgb(0x2D5F8B)
        contentMode = .redraw
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override func draw(_ rect: CGRect) {
        let unit = bounds.width / 1920
        func box(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ color: UInt32, radius: CGFloat = 0) {
            let frame = CGRect(x: x * unit, y: y * unit, width: width * unit, height: height * unit)
            Palette.rgb(color).setFill()
            UIBezierPath(roundedRect: frame, cornerRadius: radius * unit).fill()
        }
        func label(_ text: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ color: UInt32) {
            let attributes: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: size * unit),
                .foregroundColor: Palette.rgb(color),
            ]
            (text as NSString).draw(at: CGPoint(x: x * unit, y: y * unit), withAttributes: attributes)
        }

        box(0, 0, 1920, 1080, 0x2D5F8B)
        for index in 0..<4 {
            box(48, 48 + CGFloat(index) * 150, 72, 72, index == 0 ? 0xE9EEF2 : 0xF0C45A, radius: 10)
            label(["資源回收筒", "十二月", "相片", "專案"][index], 40, 126 + CGFloat(index) * 150, 24, 0xFFFFFF)
        }
        box(260, 120, 980, 700, 0xF7F8FA, radius: 14)
        box(260, 120, 980, 56, 0xE2E6EB, radius: 14)
        label("會議紀錄 - 記事本", 292, 134, 26, 0x1D2329)
        for line in 0..<9 {
            let width: CGFloat = [820, 760, 880, 540, 0, 800, 860, 690, 420][line]
            box(300, 220 + CGFloat(line) * 58, width, 16, 0xB8C0C9, radius: 8)
        }
        box(1120, 360, 680, 520, 0xFFFFFF, radius: 14)
        box(1120, 360, 680, 56, 0xD5E7DF, radius: 14)
        label("年度預算表", 1152, 374, 26, 0x1D2329)
        for bar in 0..<7 {
            let height: CGFloat = [140, 210, 180, 290, 250, 330, 370][bar]
            box(1170 + CGFloat(bar) * 86, 840 - height, 54, height, 0x2F8F6B, radius: 6)
        }
        box(0, 1016, 1920, 64, 0x18222C)
        for index in 0..<6 {
            box(740 + CGFloat(index) * 74, 1026, 44, 44, [0x4AA3DF, 0xF0C45A, 0x6CC08B, 0xE27D60, 0xB58AD6, 0x9FB3C8][index], radius: 8)
        }
        label("14:32", 1810, 1030, 28, 0xFFFFFF)
    }
}
#endif
