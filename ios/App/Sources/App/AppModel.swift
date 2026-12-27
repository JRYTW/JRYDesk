import Combine
import Foundation
import JRYDeskCore
import UIKit
import UniformTypeIdentifiers

/// Whether the server answers: the weather in the light box of the home screen.
enum ServerStatus: Equatable {
    case unset, checking, online, offline
}

/// What the screens show, published for SwiftUI, and the one place that knows the session.
@MainActor
final class AppModel: ObservableObject {
    @Published private(set) var state = SessionState()
    @Published private(set) var files = FilesState()
    @Published private(set) var hosts: [KnownHost] = []
    @Published private(set) var prefs: Prefs
    @Published private(set) var serverStatus = ServerStatus.unset
    @Published private(set) var update = UpdateState.off
    @Published private(set) var book = BookState()
    @Published private(set) var tunnel = TunnelState()
    @Published private(set) var account = AccountState()
    /// By id. No entry: nobody knows.
    @Published private(set) var online: [String: Bool] = [:]
    /// The version that the home screen offers. Each one only once; the settings always have it.
    @Published private(set) var updateOffer: String?
    /// Set by the scene delegate: SwiftUI's scenePhase does not follow a scene that UIKit made.
    @Published private(set) var isActive = false

    let store: Store
    let links: AppLinks
    let session: SessionController
    let updates: UpdateCenter
    let bookSync: BookSync
    let accounts: AccountCenter
    let presence: PresenceCenter
    let signInSheet = SignInSheet()
    let screens = SystemScreens()
    let recordings: Recordings
    private var probe = 0
    private var background = UIBackgroundTaskIdentifier.invalid
    #if DEBUG
    private(set) var demo: DemoScreen?
    #endif

    init() {
        let defaults = DefaultsStore()
        let store = Store(defaults: defaults, secure: KeychainStore())
        self.store = store
        links = AppLinks()
        session = SessionController(store: store, links: links, clientName: UIDevice.current.name)
        updates = UpdateCenter(store: store, defaults: defaults)
        let home: @MainActor () -> ServerAddress? = { store.prefs.server ?? AppInfo.server }
        bookSync = BookSync(store: store, http: WebHttp(), home: home)
        accounts = AccountCenter(store: store, http: WebHttp(), deviceName: UIDevice.current.name, home: home)
        presence = PresenceCenter(store: store, http: WebHttp(), home: home)
        prefs = store.prefs
        hosts = store.hosts
        #if DEBUG
        if let screen = DemoScreen.requested {
            recordings = Recordings(demo: DemoData.videos)
            showDemo(screen)
            return
        }
        #endif
        recordings = Recordings()
        applyPrefs()
        state = session.state
        files = session.transfers.state
        tunnel = session.tunnel.state
        update = updates.state
        book = bookSync.state
        account = accounts.state
        serverStatus = server == nil ? .unset : .checking
        session.onChange = { [weak self] state in self?.state = state }
        session.transfers.onChange = { [weak self] files in self?.files = files }
        session.tunnel.onChange = { [weak self] tunnel in self?.tunnel = tunnel }
        store.onChange = { [weak self] in self?.readStore() }
        updates.onChange = { [weak self] update in
            self?.update = update
            self?.offerUpdate()
        }
        offerUpdate()
        accounts.onChange = { [weak self] account in self?.accountChanged(account) }
        presence.onChange = { [weak self] online in self?.online = online }
        session.badge = { [weak self] server in self?.accounts.badge(for: server) }
        bookSync.onChange = { [weak self] book in self?.book = book }
        screens.say = { [weak self] text in self?.session.toast(text) }
        session.platform = self
        // A picked folder may only be read between these two.
        session.transfers.beginAccess = { $0.startAccessingSecurityScopedResource() }
        session.transfers.endAccess = { $0.stopAccessingSecurityScopedResource() }
        session.transfers.removeLeftovers()
        ItemCopy.removeLeftovers()
        bookSync.start()
        followAccountBook()
        bookSync.onAccountBookGone = { [weak self] in self?.accounts.refresh() }
        accounts.start()
    }

    private func readStore() {
        hosts = store.hosts
        presence.hostsChanged()
        prefs = store.prefs
        applyPrefs()
    }

    private func applyPrefs() {
        Skin.shared.use(prefs.look)
        links.hardwareDecoding = prefs.hardware
    }

    // MARK: Account

    private func accountChanged(_ account: AccountState) {
        let before = self.account
        self.account = account
        if account.info?.forced == true { updates.checkForced() }
        guard before.me != account.me else { return }
        followAccountBook()
        // A connection that began without the licence goes on with it.
        session.showBadge()
    }

    /// The list of computers belongs to the account, for as long as somebody is signed in.
    private func followAccountBook() {
        bookSync.follow(account.signedIn ? account.me?.book : nil, server: server)
    }

    func signIn() {
        #if DEBUG
        if demo != nil { return }
        #endif
        guard let url = accounts.beginSignIn() else { return }
        signInSheet.open(url, scheme: "jrydesk") { [weak self] answer, failed in
            self?.accounts.finishSignIn(answer, failed: failed)
        }
    }

    // MARK: Home screen

    private func offerUpdate() {
        switch update {
        case let .available(release):
            guard release.label != store.prefs.offeredUpdate else { return }
            store.setPrefs { $0.offeredUpdate = release.label }
            updateOffer = release.label
        case .current, .off:
            updateOffer = nil
        case .unknown, .checking, .failed:
            break
        }
    }

    /// Nothing goes on without the newest version.
    var mustUpdate: Bool {
        guard case .available = update else { return false }
        return account.info?.forced == true
    }

    func closeUpdateOffer() {
        updateOffer = nil
    }

    /// Whether computers are on is only asked while somebody looks at the list.
    func watchPresence(_ on: Bool) {
        #if DEBUG
        if demo != nil { return }
        #endif
        if on { presence.show() } else { presence.hide() }
        bookSync.watchList(on)
    }

    /// The desktop background of a computer; a drawn landscape while it is unknown.
    func cover(_ hostId: String) -> UIImage {
        #if DEBUG
        if demo != nil, let image = DemoData.cover(hostId) { return image }
        #endif
        return PaperPicture.cover(hostId: hostId, data: store.cover(hostId))
    }

    var showsRemote: Bool {
        state.phase == .connected || state.phase == .reconnecting
    }

    // MARK: Foreground

    func enterForeground() {
        endBackgroundTask()
        session.willEnterForeground()
        bookSync.sync()
        #if DEBUG
        if demo != nil { return }
        #endif
        accounts.start()
    }

    func setActive(_ active: Bool) {
        isActive = active
    }

    /// iOS allows about half a minute more: enough to look up a code in an authenticator app, or to finish a file.
    func enterBackground() {
        isActive = false
        guard state.phase != .idle, state.phase != .ended else { return }
        endBackgroundTask()
        background = UIApplication.shared.beginBackgroundTask(withName: "session") { [weak self] in
            self?.endBackgroundTask()
        }
        // The encoder does not work in the background.
        session.stopRecording()
        session.didEnterBackground()
    }

    private func endBackgroundTask() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    // MARK: Server

    /// For ids without an address.
    var server: ServerAddress? { prefs.server ?? AppInfo.server }

    func setServer(_ server: ServerAddress?) {
        store.setPrefs { $0.server = server == AppInfo.server ? nil : server }
        updates.serverChanged()
        accounts.refresh()
        followAccountBook()
        Task { await checkServer() }
    }

    /// Asks the server whether it is there. The last question wins.
    func checkServer() async {
        #if DEBUG
        if demo != nil { return }
        #endif
        probe += 1
        let mine = probe
        guard let url = server?.url("/api/health") else {
            serverStatus = .unset
            return
        }
        if serverStatus != .online { serverStatus = .checking }
        let data = try? await SmallFetch.get(url, limit: 4096, timeout: 8)
        guard mine == probe else { return }
        serverStatus = data.map(Self.isHealthy) == true ? .online : .offline
    }

    func checkForUpdates() {
        #if DEBUG
        if demo != nil { return }
        #endif
        updates.checkIfDue()
    }

    private static func isHealthy(_ data: Data) -> Bool {
        (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["ok"] as? Bool == true
    }

    // MARK: Connecting

    enum ConnectFailure: Equatable {
        case text(FailureText)
        /// Only an id, and no server is known.
        case noServer
    }

    /// Connects to what was typed. Nil when that is under way.
    func connect(typed: String) -> ConnectFailure? {
        do {
            let address = try DeskAddress(typed)
            return connect(address)
        } catch let error as DeskAddressError {
            return .text(Failures.text(error))
        } catch {
            return .text(Failures.text(DeskAddressError.id))
        }
    }

    func connect(_ address: DeskAddress) -> ConnectFailure? {
        guard let server = address.server ?? store.host(address.hostId)?.server ?? server else { return .noServer }
        session.connect(server: server, hostId: address.hostId, password: address.password)
        return nil
    }

    /// The code on the computer names its server, which from then on also serves ids typed by hand.
    func connect(scanned link: ServerLink) -> ConnectFailure? {
        if server == nil { setServer(link.server) }
        guard let id = link.hostId else { return nil }
        return connect(DeskAddress(hostId: id, server: link.server, password: link.password))
    }

    /// The server to ask for it. Nil when the computer cannot be woken from here.
    func wakeable(_ hostId: String) -> ServerAddress? {
        guard let host = hosts.first(where: { $0.id == hostId }), host.wake != nil else { return nil }
        return host.server ?? server
    }

    func wake(_ hostId: String) {
        guard let server = wakeable(hostId) else { return }
        session.wake(server: server, hostId: hostId)
    }

    func readStats() async -> LinkStats? {
        #if DEBUG
        if demo != nil { return DemoData.stats }
        #endif
        return await session.stats()
    }

    // MARK: Clipboard

    func copyToPhone(_ text: String) {
        UIPasteboard.general.string = text
        session.toast(t("已複製到手機"))
    }

    /// Whoever has it sees the list of computers, so it does not stay on the pasteboard.
    func copySyncKey(_ key: String) {
        UIPasteboard.general.setItems(
            [[UTType.utf8PlainText.identifier: key]],
            options: [.expirationDate: Date().addingTimeInterval(600)]
        )
        session.toast(t("已複製同步碼"))
    }

    func copyPicture(_ picture: URL) {
        guard let data = try? Data(contentsOf: picture) else { return session.toast(t("無法讀取圖片")) }
        UIPasteboard.general.setData(data, forPasteboardType: UTType.png.identifier)
    }

    /// Pictures and files of the phone, to the clipboard of the computer. A single picture can be pasted as one.
    func sendToClipboard(_ items: [UploadItem], picture: Bool) {
        guard let first = items.first else { return }
        Task {
            if picture, items.count == 1, let png = await ItemCopy.png(first.url) {
                if png != first.url { try? FileManager.default.removeItem(at: first.url) }
                await put(.image, t("圖片.png"), [UploadItem(url: png, name: t("圖片.png"), temporary: true)])
            } else {
                let name = items.count == 1 ? first.name ?? first.url.lastPathComponent : t("{n} 個檔案", ["n": items.count])
                await put(.files, name, items)
            }
        }
    }

    private func put(_ kind: OfferKind, _ name: String, _ items: [UploadItem]) async {
        guard let done = await session.clip.put(kind, name: name, items) else { return }
        guard done else { return session.toast(kind == .image ? t("無法把圖片放到電腦的剪貼簿") : t("無法把檔案放到電腦的剪貼簿")) }
        let paste = ToastAction(t("在電腦上貼上")) { [weak self] in self?.session.input.combo(["ControlLeft", "KeyV"]) }
        session.toast(t("已放到電腦的剪貼簿"), actions: state.permissions.input ? [paste] : [])
    }

    #if DEBUG
    private func showDemo(_ screen: DemoScreen) {
        demo = screen
        let data = DemoData(screen)
        state = data.state
        files = data.files
        hosts = data.hosts
        prefs = data.prefs
        serverStatus = data.serverStatus
        update = data.update
        book = data.book
        tunnel = data.tunnel
        account = data.account
        online = data.online
        updateOffer = data.updateOffer
        Skin.shared.use(prefs.look)
    }
    #endif
}

// MARK: What the session asks of the phone

extension AppModel: SessionPlatform {
    func clipArrived(_ offered: ClipState.Offered) {
        let what = offered.offer.title
        switch offered.step {
        case .there:
            session.toast(t("電腦複製了{text}", ["text": what]), actions: [ToastAction(t("取回")) { [weak self] in self?.session.clip.fetch() }], key: "clip")
        case .failed:
            session.toast(t("無法取回{text}", ["text": what]), actions: [ToastAction(t("重試")) { [weak self] in self?.session.clip.fetch() }], key: "clip")
        case .ready:
            if offered.offer.kind == .image, let picture = offered.files.first {
                copyPicture(picture)
                session.toast(t("已取回電腦複製的圖片"), key: "clip")
            } else {
                session.toast(t("已取回{text}", ["text": what]), actions: fileActions(offered.files), key: "clip")
            }
        case .coming:
            break
        }
    }

    func fileActions(_ urls: [URL]) -> [ToastAction] {
        [
            ToastAction(t("儲存")) { [weak self] in self?.screens.export(urls) },
            ToastAction(t("分享")) { [weak self] in self?.screens.share(urls) },
        ]
    }

    func printArrived(_ offer: Offer, _ files: [URL]) {
        guard let document = files.first else { return }
        let print = ToastAction(t("列印")) { [weak self] in self?.screens.print(document, name: offer.name) }
        let save = ToastAction(t("儲存")) { [weak self] in self?.screens.export([document]) }
        session.toast(t("電腦印出了「{name}」", ["name": offer.name]), actions: [print, save], stay: true, key: SessionController.printKey(offer.id))
    }

    func record(
        _ peer: any PeerLink, width: Int, height: Int, sound: Bool, failed: @escaping @MainActor () -> Void
    ) async throws -> any Recording {
        guard let peer = peer as? WebRTCPeer, let track = peer.videoTrack else { throw RecorderError.unavailable }
        let recorder = try Recorder(width: width, height: height, sound: sound, failed: failed)
        recorder.renderFrame(peer.lastFrame.frame)
        track.add(recorder)
        if sound { links.audio.listen { [weak recorder] in recorder?.hear($0) } }
        let computer = state.hostName
        return LiveRecording { [weak self] in
            track.remove(recorder)
            self?.links.audio.listen(nil)
            let file = try await recorder.stop()
            guard let self else { return }
            let video = try self.recordings.keep(file, of: computer)
            let text = self.isActive ? t("錄影完成") : t("錄影已停止")
            self.session.toast(text, actions: self.videoActions(video), stay: true, key: "record")
        }
    }

    private func videoActions(_ video: URL) -> [ToastAction] {
        [
            ToastAction(t("播放")) { [weak self] in self?.screens.play(video) },
            ToastAction(t("分享")) { [weak self] in self?.screens.share([video]) },
            ToastAction(t("存到照片")) { [weak self] in self?.screens.saveToPhotos(video) },
        ]
    }
}

@MainActor
private final class LiveRecording: Recording {
    private let end: @MainActor () async throws -> Void

    init(end: @escaping @MainActor () async throws -> Void) {
        self.end = end
    }

    func stop() async throws {
        try await end()
    }
}

extension Offer {
    /// Follows a verb.
    var title: String {
        if kind == .image { return t("一張圖片") }
        let top = items.filter { !$0.rel.contains("/") }
        guard top.count == 1, let one = top.first else { return t("{n} 個項目", ["n": top.count]) }
        return one.dir ? t("資料夾「{name}」", ["name": one.rel]) : t("「{name}」", ["name": one.rel])
    }
}
