import Combine
import JRYDeskCore
import SwiftUI
import UIKit
import WebRTC

/// The remote screen while a session runs.
final class RemoteViewController: UIViewController {
    private let model: AppModel
    private let sticky = StickyModifiers()
    private let surface: SurfaceView
    private let videoView: RTCMTLVideoView?
    private let painter: EveryFrame?
    private let videoSize = VideoSizeObserver()
    private let keyField = KeyField()
    private let keyRow: KeyRowView
    private let fan = FanController()
    private let waiting = UIStackView()
    private let toastHost: UIHostingController<ToastStack>
    private let statusHost: UIHostingController<StatusCorner>
    private let reconnectHost: UIHostingController<ReconnectView>
    private var board: UIHostingController<WhiteboardBar>?
    private var mouse: UIHostingController<MouseBar>?

    private var track: RTCVideoTrack?
    private var hasPicture = false
    private var lastPhase = Phase.connected
    private var subscriptions: Set<AnyCancellable> = []
    private var appeared = false
    /// Set before the text field gets the focus, because the keyboard announces its size in the middle of that.
    private var wantsKeyboard = false

    init(model: AppModel) {
        self.model = model
        let picture: UIView
        var video: RTCMTLVideoView?
        #if DEBUG
        if model.demo != nil {
            picture = DemoDesktopView()
        } else {
            let view = RTCMTLVideoView(frame: .zero)
            video = view
            picture = view
        }
        #else
        let view = RTCMTLVideoView(frame: .zero)
        video = view
        picture = view
        #endif
        videoView = video
        painter = video.map(EveryFrame.init)
        surface = SurfaceView(picture: picture, input: model.session.input, sticky: sticky, displaySize: { [weak model] in
            guard let display = model?.state.activeDisplay else { return nil }
            return (width: Double(display.width), height: Double(display.height))
        })
        keyRow = KeyRowView(sticky: sticky)
        toastHost = UIHostingController(rootView: ToastStack(toasts: [], moving: [], model: model))
        let session = model.session
        statusHost = UIHostingController(rootView: StatusCorner(
            status: StageStatus(model.state),
            onStopRecording: { session.stopRecording() },
            onSas: { session.system(.sas) }
        ))
        reconnectHost = UIHostingController(rootView: ReconnectView(
            cover: model.cover(model.state.hostId),
            handoff: false,
            onRetry: { session.retryNow() },
            onStop: { session.disconnect() }
        ))
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    // MARK: System behaviour

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }
    override var canBecomeFirstResponder: Bool { true }
    /// iOS would take three fingers for undo, copy and paste.
    override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }

    // MARK: Lifecycle

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.stage
        buildViews()
        connectParts()

        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(keyboardMoved(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        center.addObserver(self, selector: #selector(keyboardHides(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)

        // The published value is passed on, because the model still holds the old one at this point.
        model.$state
            .sink { [weak self] state in self?.apply(state) }
            .store(in: &subscriptions)
        model.$files
            .map(\.moving)
            .removeDuplicates()
            .sink { [weak self] moving in self?.showToasts(moving: moving) }
            .store(in: &subscriptions)
        model.$prefs
            .sink { [weak self] prefs in
                self?.surface.pointer.mode = prefs.mode
                self?.surface.pointer.speed = prefs.speed
                self?.fan.hasBall = prefs.ball
            }
            .store(in: &subscriptions)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !appeared else { return }
        appeared = true
        becomeFirstResponder()
        #if DEBUG
        if let demo = model.demo {
            openDemo(demo)
            return
        }
        #endif
        announce(t("連上了"))
        if !model.prefs.helpSeen { openTutorial() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutOverlays()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        fan.close()
        #if DEBUG
        if let demo = model.demo, [.fanRight, .fanLeft, .confirm].contains(demo) {
            coordinator.animate(alongsideTransition: nil) { [weak self] _ in self?.openDemo(demo) }
        }
        #endif
    }

    /// Lets go of everything for good; the view controller is about to be removed.
    func shutDown() {
        subscriptions = []
        NotificationCenter.default.removeObserver(self)
        model.session.onCursor = nil
        model.links.onVideoTrack = nil
        attach(nil)
        releaseInput()
        surface.shutDown()
    }

    /// For moments when nobody can be typing or pointing: the app goes away, or the connection does.
    func releaseInput() {
        closeKeyboard()
        surface.releaseAll()
        sticky.clear()
    }

    /// Makes this screen the receiver of the hardware keyboard.
    func takeFocus() {
        guard viewIfLoaded?.window != nil, presentedViewController == nil, !keyField.isFirstResponder else { return }
        becomeFirstResponder()
    }

    // MARK: Building

    private func buildViews() {
        surface.frame = view.bounds
        surface.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(surface)
        view.addSubview(keyField)

        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.color = Palette.stageInk
        spinner.startAnimating()
        let note = UILabel()
        note.text = t("等待電腦畫面…")
        note.font = .preferredFont(forTextStyle: .body)
        note.adjustsFontForContentSizeCategory = true
        note.textColor = Palette.stageInk
        waiting.spacing = 10
        waiting.alignment = .center
        waiting.isUserInteractionEnabled = false
        waiting.translatesAutoresizingMaskIntoConstraints = false
        waiting.addArrangedSubview(spinner)
        waiting.addArrangedSubview(note)
        view.addSubview(waiting)

        addHost(statusHost)
        fan.attach(to: view)
        addHost(reconnectHost)
        reconnectHost.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        reconnectHost.view.frame = view.bounds
        reconnectHost.view.isHidden = true
        addHost(toastHost)
        toastHost.view.isHidden = true

        NSLayoutConstraint.activate([
            waiting.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            waiting.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }

    private func addHost(_ host: UIViewController) {
        addChild(host)
        host.view.backgroundColor = .clear
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    private func connectParts() {
        connectFan()
        surface.echoMs = { [weak model] in max(300, (model?.state.rttMs ?? 0) * 1.5 + 250) }

        keyField.inputAccessoryView = keyRow
        keyField.onOps = { [weak self] ops in
            guard let self else { return }
            self.model.session.input.apply(ops, sticky: self.sticky)
        }
        keyField.onPresses = { [weak self] presses, down in
            guard let self else { return presses }
            return self.surface.handle(presses, down: down, typing: true, composing: self.keyField.isComposing)
        }
        keyField.onFocus = { [weak self] focused in
            guard let self, !focused else { return }
            self.wantsKeyboard = false
            self.sticky.clear()
            self.surface.releaseAll()
        }
        keyRow.onPress = { [weak self] code in
            guard let self else { return }
            self.model.session.input.press(code, sticky: self.sticky)
        }
        keyRow.onHide = { [weak self] in
            self?.closeKeyboard()
            self?.takeFocus()
        }
        sticky.onChange = { [weak self] in self?.keyRow.refresh() }

        videoSize.onSize = { [weak self] size in self?.pictureChanged(to: size) }
        videoView?.videoContentMode = .scaleToFill
        videoView?.delegate = videoSize
        model.links.onVideoTrack = { [weak self] track in
            // Without a new picture the last one stays, under the note about the lost connection.
            if track != nil { self?.attach(track) }
        }
        attach(model.links.videoTrack)
        model.session.onCursor = { [weak self] cursor in
            self?.surface.pointer.onHostCursor(x: cursor.x, y: cursor.y, inside: cursor.inside)
        }

        #if DEBUG
        if surface.picture is DemoDesktopView {
            pictureChanged(to: CGSize(width: 1920, height: 1080))
        }
        #endif
    }

    // MARK: Picture

    func pausePicture(_ paused: Bool) {
        videoView?.isEnabled = !paused
        if !paused { painter?.again() }
    }

    private func attach(_ next: RTCVideoTrack?) {
        guard let painter, next !== track else { return }
        track?.remove(painter)
        track = next
        next?.add(painter)
    }

    private func pictureChanged(to size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        hasPicture = true
        waiting.isHidden = true
        surface.view.setVideo(width: Double(size.width), height: Double(size.height))
        painter?.again()
    }

    // MARK: State

    private func apply(_ state: SessionState) {
        let reconnecting = state.phase == .reconnecting
        if reconnecting, lastPhase != .reconnecting {
            fan.close()
            releaseInput()
            closeMouse()
            announce(state.handoff ? t("正在切換到你的桌面") : t("正在重新連線"))
        } else if state.phase == .connected, lastPhase == .reconnecting {
            announce(t("連上了"))
        }
        lastPhase = state.phase
        if !state.permissions.input { closeMouse() }
        if !state.permissions.input, keyField.isFirstResponder {
            closeKeyboard()
        }
        if board != nil, reconnecting || state.drawingBlocked != nil {
            closeBoard()
            if let reason = state.drawingBlocked {
                // Later, because the model is in the middle of taking over this state.
                onMain { [model] in model.session.toast(reason) }
            }
        }
        if reconnectHost.rootView.handoff != state.handoff {
            reconnectHost.rootView.handoff = state.handoff
        }
        if reconnectHost.view.isHidden == reconnecting {
            reconnectHost.view.isHidden = !reconnecting
            // Nothing behind it can be used meanwhile.
            reconnectHost.view.accessibilityViewIsModal = reconnecting
        }
        waiting.isHidden = hasPicture || reconnecting
        let status = StageStatus(state)
        if statusHost.rootView.status != status {
            statusHost.rootView.status = status
            view.setNeedsLayout()
        }
        if fan.button.unread != state.unread {
            fan.button.unread = state.unread
        }
        if toastHost.rootView.toasts != state.toasts {
            showToasts(state.toasts)
        }
    }

    private func announce(_ text: String) {
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    private func showToasts(_ toasts: [Toast]? = nil, moving: [Transfer]? = nil) {
        let shown = toastHost.rootView
        let next = ToastStack(toasts: toasts ?? shown.toasts, moving: moving ?? shown.moving, model: model)
        toastHost.rootView = next
        toastHost.view.isHidden = next.toasts.isEmpty && next.moving.isEmpty
        view.setNeedsLayout()
    }

    private func layoutOverlays() {
        let safe = view.safeAreaInsets
        let bounds = view.bounds
        let bottom = max(safe.bottom, surface.keyboardHeight)
        fan.button.area = CGRect(
            x: safe.left,
            y: safe.top,
            width: max(0, bounds.width - safe.left - safe.right),
            height: max(0, bounds.height - safe.top - bottom)
        )
        let room = bounds.width - safe.left - safe.right
        var top = safe.top + 8
        let status = statusHost.rootView.status
        statusHost.view.isHidden = status.isEmpty
        statusHost.view.isUserInteractionEnabled = status.hasButtons
        if !status.isEmpty {
            let size = statusHost.sizeThatFits(in: CGSize(width: max(0, room - 16), height: 400))
            statusHost.view.frame = CGRect(x: safe.left + 8, y: top, width: size.width, height: size.height)
            top += size.height + 8
        }
        if let board {
            let size = board.sizeThatFits(in: CGSize(width: max(0, room - 20), height: 400))
            board.view.frame = CGRect(
                x: safe.left + (room - size.width) / 2,
                y: bounds.height - safe.bottom - size.height - 10,
                width: size.width,
                height: size.height
            )
        }
        if let mouse {
            let size = mouse.sizeThatFits(in: CGSize(width: max(0, room - 20), height: 400))
            mouse.view.frame = CGRect(
                x: safe.left + (room - size.width) / 2,
                y: bounds.height - bottom - size.height - 10,
                width: size.width,
                height: size.height
            )
        }
        guard !toastHost.view.isHidden else { return }
        let size = toastHost.sizeThatFits(in: CGSize(width: max(0, min(480, room - 20)), height: 500))
        toastHost.view.frame = CGRect(x: safe.left + (room - size.width) / 2, y: top, width: size.width, height: size.height)
    }

    // MARK: Whiteboard

    private func openBoard() {
        guard board == nil, model.state.phase == .connected else { return }
        releaseInput()
        closeMouse()
        let pen = model.session.makePen(DrawingTool.last.style)
        let bar = UIHostingController(rootView: WhiteboardBar(pen: pen) { [weak self] in self?.closeBoard() })
        addHost(bar)
        view.insertSubview(bar.view, belowSubview: reconnectHost.view)
        board = bar
        fan.isEnabled = false
        surface.setPen(pen)
        view.setNeedsLayout()
    }

    private func closeBoard() {
        guard let bar = board else { return }
        board = nil
        surface.setPen(nil)
        fan.isEnabled = true
        bar.willMove(toParent: nil)
        bar.view.removeFromSuperview()
        bar.removeFromParent()
        takeFocus()
    }

    // MARK: Mouse as buttons

    private func openMouse() {
        guard mouse == nil, board == nil, model.state.phase == .connected else { return }
        let bar = UIHostingController(rootView: MouseBar(surface: surface) { [weak self] in self?.closeMouse() })
        addHost(bar)
        // The palm and its fan stay above it.
        view.insertSubview(bar.view, aboveSubview: statusHost.view)
        mouse = bar
        view.setNeedsLayout()
    }

    private func closeMouse() {
        guard let bar = mouse else { return }
        mouse = nil
        surface.hold(false)
        bar.willMove(toParent: nil)
        bar.view.removeFromSuperview()
        bar.removeFromParent()
        takeFocus()
    }

    // MARK: Fan menu

    private func connectFan() {
        fan.contents = { [weak self] in self?.fanContents() ?? [] }
        fan.canOpen = { [weak self] in
            guard let self else { return false }
            return self.presentedViewController == nil && self.model.state.phase == .connected
        }
        fan.onOpen = { [weak self] in
            guard let self else { return }
            // Between the keyboard and the upper edge of a phone on its side there is no room for leaves.
            if self.fan.button.area.height < 260, self.keyField.isFirstResponder {
                self.closeKeyboard()
                self.view.layoutIfNeeded()
            }
            self.surface.releaseAll()
            self.surface.accessibilityElementsHidden = true
            self.surface.isAccessibilityElement = false
        }
        fan.onClose = { [weak self] in
            self?.surface.accessibilityElementsHidden = false
            self?.surface.isAccessibilityElement = true
        }
        fan.onMore = { [weak self] in self?.openPanel(nil) }
        fan.onPick = { [weak self] item in self?.picked(item) }
    }

    private var modeName: String {
        model.prefs.mode == .touch ? t("觸控") : t("滑鼠")
    }

    private func fanContents() -> [FanMenu.Content] {
        let hasChoice = model.state.displays.count > 1
        return [
            FanMenu.Content(item: .keyboard, symbol: "keyboard", title: t("鍵盤"), note: nil),
            FanMenu.Content(item: .mode, symbol: "cursorarrow.motionlines", title: t("輸入模式"), note: modeName),
            hasChoice
                ? FanMenu.Content(item: .display, symbol: "display.2", title: t("螢幕"), note: nil)
                : FanMenu.Content(item: .quality, symbol: "slider.horizontal.3", title: t("畫質"), note: nil),
            FanMenu.Content(item: .actions, symbol: "command", title: t("動作"), note: nil),
            FanMenu.Content(item: .disconnect, symbol: "xmark.circle", title: t("中斷連線"), note: nil),
        ]
    }

    private func picked(_ item: FanMenu.Item) {
        switch item {
        case .keyboard:
            fan.close()
            toggleKeyboard()
        case .mode:
            // The leaf turns over and the fan stays, to show what was chosen.
            let next: PointerMode = model.prefs.mode == .touch ? .trackpad : .touch
            model.store.setPrefs { $0.mode = next }
            fan.menu?.setNote(next == .touch ? t("觸控") : t("滑鼠"), for: .mode)
            model.session.toast(next == .touch ? t("觸控模式：點哪裡就按哪裡") : t("滑鼠模式"))
        case .display:
            fan.close()
            openPanel(.display)
        case .quality:
            fan.close()
            openPanel(.quality)
        case .actions:
            fan.close()
            openPanel(.actions)
        case .disconnect:
            fan.close()
            model.session.disconnect()
        }
    }

    // MARK: Keyboard

    private func toggleKeyboard() {
        if keyField.isFirstResponder {
            closeKeyboard()
            takeFocus()
        } else {
            openKeyboard()
        }
    }

    private func openKeyboard() {
        guard model.state.permissions.input else {
            model.session.toast(t("電腦沒有開放鍵盤與滑鼠"))
            return
        }
        keyField.empty()
        wantsKeyboard = true
        _ = keyField.becomeFirstResponder()
    }

    private func closeKeyboard() {
        if keyField.isFirstResponder {
            _ = keyField.resignFirstResponder()
        }
    }

    @objc private func keyboardMoved(_ note: Notification) {
        guard
            let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
            let screen = view.window?.screen
        else { return }
        let local = view.convert(frame, from: screen.coordinateSpace)
        // A floating or split iPad keyboard covers something, but not the bottom of the picture.
        let docked = local.maxY >= view.bounds.maxY - 1 && local.width >= view.bounds.width * 0.8
        setKeyboardHeight(docked ? max(0, view.bounds.maxY - local.minY) : 0)
    }

    @objc private func keyboardHides(_ note: Notification) {
        setKeyboardHeight(0)
    }

    private func setKeyboardHeight(_ height: CGFloat) {
        // The keyboard of a text field in the panel does not concern this screen.
        surface.keyboardHeight = wantsKeyboard ? height : 0
        view.setNeedsLayout()
    }

    // The text field passes keys up that it turns into text; those must not be sent a second time.
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        super.pressesBegan(unhandled(presses, down: true), with: event)
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        super.pressesEnded(unhandled(presses, down: false), with: event)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        super.pressesCancelled(unhandled(presses, down: false), with: event)
    }

    private func unhandled(_ presses: Set<UIPress>, down: Bool) -> Set<UIPress> {
        guard !keyField.isFirstResponder, presentedViewController == nil else { return presses }
        return surface.handle(presses, down: down, typing: false, composing: false)
    }

    // MARK: Panel and help

    private func openPanel(_ page: PanelPage?) {
        guard presentedViewController == nil else { return }
        releaseInput()
        let actions = PanelActions(
            close: { [weak self] in self?.closeSheet(then: nil) },
            openKeyboard: { [weak self] in
                self?.closeSheet { self?.openKeyboard() }
            },
            openHelp: { [weak self] in
                self?.closeSheet { self?.openHelp() }
            },
            openBoard: { [weak self] in
                self?.closeSheet { self?.openBoard() }
            },
            openMouse: { [weak self] in
                self?.closeSheet { self?.openMouse() }
            },
            expand: { [weak self] in
                guard let sheet = self?.presentedViewController?.sheetPresentationController else { return }
                sheet.animateChanges { sheet.selectedDetentIdentifier = .large }
            }
        )
        let panel = UIHostingController(rootView: PanelView(model: model, actions: actions, page: page))
        presentSheet(panel, tall: page?.isTall ?? false)
    }

    private func openHelp() {
        guard presentedViewController == nil else { return }
        releaseInput()
        let help = UIHostingController(rootView: HelpView(
            model: model,
            onClose: { [weak self] in self?.closeSheet(then: nil) },
            onTutorial: { [weak self] in
                self?.closeSheet { self?.openTutorial() }
            }
        ))
        presentSheet(help, tall: false)
    }

    private func openTutorial() {
        guard presentedViewController == nil else { return }
        releaseInput()
        let tutorial = TutorialViewController(mode: model.prefs.mode, speed: model.prefs.speed) { [weak self] in
            self?.closeSheet(then: nil)
        }
        model.store.setPrefs { $0.helpSeen = true }
        present(tutorial, animated: true)
    }

    private func presentSheet(_ controller: UIViewController, tall: Bool) {
        controller.modalPresentationStyle = .pageSheet
        controller.preferredContentSize = CGSize(width: 430, height: 620)
        controller.view.backgroundColor = Palette.background
        if let sheet = controller.sheetPresentationController {
            sheet.detents = [.medium(), .large()]
            sheet.selectedDetentIdentifier = tall ? .large : .medium
            sheet.prefersGrabberVisible = true
            // On a phone on its side: a narrow sheet that leaves some of the picture visible.
            sheet.prefersEdgeAttachedInCompactHeight = true
            sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
        }
        controller.presentationController?.delegate = self
        present(controller, animated: true)
    }

    private func closeSheet(then next: (() -> Void)?) {
        dismiss(animated: true) { [weak self] in
            self?.takeFocus()
            next?()
        }
    }

    #if DEBUG
    private func openDemo(_ demo: DemoScreen) {
        switch demo {
        case .panel, .limited: openPanel(nil)
        case .quality: openPanel(.quality)
        case .actions: openPanel(.actions)
        case .pointer: openPanel(.pointer)
        case .display: openPanel(.display)
        case .files: openPanel(.files)
        case .chat: openPanel(.chat)
        case .clipboard, .offer: openPanel(.clipboard)
        case .privacy: openPanel(.privacy)
        case .tunnel, .browser: openPanel(.tunnel)
        case .stats: openPanel(.stats)
        case .board: drawDemo()
        case .mouse: openMouse()
        case .help: openHelp()
        case .keyboard: openKeyboard()
        case .fanRight, .fanLeft: fan.open(right: demo == .fanRight, y: nil)
        case .confirm:
            fan.open(right: nil, y: nil)
            fan.menu?.showQuestion()
        default: break
        }
    }

    private func drawDemo() {
        openBoard()
        // Nothing brings these strokes back as video.
        surface.echoMs = { .infinity }
        let pen = model.session.makePen(PenStyle(color: "#e5352b", width: 0.01))
        surface.setPen(pen)
        pen.down(0.14, 0.62)
        for step in 1...60 {
            let turn = Double(step) / 60 * 2 * .pi
            pen.move(0.36 - 0.22 * cos(turn), 0.62 + 0.16 * sin(turn))
        }
        pen.up()
        pen.style = PenStyle(color: "#ffd21f", width: 0.055)
        pen.down(0.17, 0.32)
        pen.move(0.56, 0.32)
        pen.up()
    }
    #endif
}

extension RemoteViewController: UIAdaptivePresentationControllerDelegate {
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        takeFocus()
    }
}

/// WebRTC reports the size through its own protocol, on a thread it does not promise.
private final class VideoSizeObserver: NSObject, RTCVideoViewDelegate {
    var onSize: (@MainActor (CGSize) -> Void)?

    func videoView(_ videoView: RTCVideoRenderer, didChangeVideoSize size: CGSize) {
        onMain { self.onSize?(size) }
    }
}
