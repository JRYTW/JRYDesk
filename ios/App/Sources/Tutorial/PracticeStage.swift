import JRYDeskCore
import UIKit

/// A small desktop made of paper. The fingers on it go through the same recogniser and pointer as on the remote
/// screen, but behind them there is only PracticeDesk: no connection, and nothing that could reach a computer.
final class PracticeStage: UIView {
    /// The step was done right.
    var onDone: ((PracticeDesk.Step) -> Void)?
    var onShowing: ((Bool) -> Void)?
    var onMissed: ((Bool) -> Void)?

    let desk = PracticeDesk()
    private let mode: PointerMode
    private let view = ViewTransform()
    private var pointer: PointerController!
    private var fingers: FingerInput!

    private let board = PracticeBoard()
    private var hands: [PaperHandView] = []
    private var clock: CADisplayLink?
    private var showStart = 0.0
    private var script: HandScript?
    private var handIsDown = false
    private let again = DelayedCall()
    #if DEBUG
    /// Screenshots stop the hand in the middle of its movement.
    var holdsHand = false
    #endif

    init(mode: PointerMode, speed: Double) {
        self.mode = mode
        super.init(frame: .zero)
        clipsToBounds = true
        isMultipleTouchEnabled = true
        isAccessibilityElement = true
        accessibilityLabel = t("練習用的桌面")
        accessibilityTraits = .allowsDirectInteraction
        accessibilityIdentifier = "practice-stage"
        addSubview(board)

        pointer = PointerController(
            sender: desk.input,
            view: view,
            displaySize: { (width: PracticeDesk.width, height: PracticeDesk.height) },
            takeModifiers: { [] }
        )
        pointer.mode = mode
        pointer.speed = speed
        fingers = FingerInput(view: self, pointer: pointer, input: desk.input)
        view.setVideo(width: PracticeDesk.width, height: PracticeDesk.height)
        view.onChange = { [weak self] in
            guard let self else { return }
            self.place()
            self.desk.zoomed(to: self.view.zoom)
        }
        desk.onChange = { [weak self] state in
            guard let self else { return }
            self.board.show(state)
            self.pointer.onHostCursor(x: state.cursor.x / PracticeDesk.width, y: state.cursor.y / PracticeDesk.height, inside: true)
            self.onMissed?(state.missed && !self.desk.rehearsing)
        }
        desk.onDone = { [weak self] step in
            guard let self else { return }
            self.again.cancel()
            self.onDone?(step)
        }
        board.show(desk.state)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    func shutDown() {
        again.cancel()
        clock?.invalidate()
        clock = nil
        fingers.shutDown()
        view.onChange = nil
    }

    // MARK: Layout

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        view.setStage(width: Double(bounds.width), height: Double(bounds.height), safe: Insets(top: 6, right: 6, bottom: 6, left: 6), keyboard: 0)
        place()
        // Turning the phone in the middle of a demonstration: the hand aims at places that have moved.
        if let script, script.stage != bounds.size {
            again.schedule(afterMs: 350) { [weak self] in self?.startShow() }
        }
    }

    private func place() {
        let scale = CGFloat(view.contentWidth) / PracticeBoard.size.width
        guard scale > 0 else { return }
        board.transform = CGAffineTransform(scaleX: scale, y: scale)
        board.center = CGPoint(x: view.left + view.contentWidth / 2, y: view.top + view.contentHeight / 2)
    }

    // MARK: Steps

    func begin(_ step: PracticeDesk.Step) {
        endShow()
        reset(step)
        if !Skin.isCalm, !UIAccessibility.isVoiceOverRunning {
            again.schedule(afterMs: 450) { [weak self] in self?.startShow() }
        }
    }

    private func reset(_ step: PracticeDesk.Step) {
        fingers.reset()
        view.zoomAt(Double(bounds.midX), Double(bounds.midY), factor: 0.01)
        desk.begin(step)
    }

    /// Lets the paper hand do it once.
    func startShow() {
        endShow()
        layoutIfNeeded()
        guard window != nil, bounds.width > 0 else { return }
        reset(desk.state.step)
        desk.rehearsing = true
        let view = self.view
        let script = HandScript(step: desk.state.step, mode: mode, stage: bounds.size) { point in
            CGPoint(
                x: view.left + point.x / PracticeDesk.width * view.contentWidth,
                y: view.top + point.y / PracticeDesk.height * view.contentHeight
            )
        }
        self.script = script
        handIsDown = false
        switch script.step {
        case .zoom: hands = [PaperHandView(fingers: 1, mirrored: true), PaperHandView(fingers: 1)]
        case .scroll: hands = [PaperHandView(fingers: 3)]
        default: hands = [PaperHandView(fingers: 1)]
        }
        for hand in hands { addSubview(hand) }
        showStart = uptimeMs()
        move(to: script.pose(at: 0))
        let clock = CADisplayLink(target: ShowClock(self), selector: #selector(ShowClock.step(_:)))
        clock.add(to: .main, forMode: .common)
        self.clock = clock
        onShowing?(true)
    }

    fileprivate func showFrame() {
        guard let script else { return }
        let now = uptimeMs()
        let t = (now - showStart) / 1000
        #if DEBUG
        if holdsHand, t >= (script.step == .move || script.step == .tap ? 0.6 : 1.0) {
            clock?.isPaused = true
            return
        }
        #endif
        let pose = script.pose(at: t)
        let arrived = script.step == .move && !pose.down && !handIsDown && t > 0.5 && cursorIsOnFolder
        if t >= script.duration || arrived {
            finishShow()
            return
        }
        move(to: pose)
        let points = pose.tips.enumerated().map { GesturePoint(id: 9000 + $0.offset, x: Double($0.element.x), y: Double($0.element.y)) }
        if pose.down, !handIsDown {
            handIsDown = true
            for (index, tip) in pose.tips.enumerated() { fingers.down(9000 + index, at: tip, now: now) }
        } else if pose.down {
            fingers.move(points, now: now)
        } else if handIsDown {
            handIsDown = false
            for point in points { fingers.up(point.id, now: now) }
        }
    }

    private var cursorIsOnFolder: Bool {
        let at = desk.state.cursor
        return abs(at.x - PracticeDesk.folder.x) < PracticeDesk.folderSize / 2 && abs(at.y - PracticeDesk.folder.y) < PracticeDesk.folderSize / 2
    }

    private func move(to pose: HandScript.Pose) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        // Above the glass the hand is a little further away from its shadow.
        let height: CGFloat = pose.down ? 0 : 12
        if hands.count == pose.tips.count {
            for (hand, tip) in zip(hands, pose.tips) { hand.center = CGPoint(x: tip.x + height * 0.6, y: tip.y + height) }
        } else if let hand = hands.first {
            let n = CGFloat(pose.tips.count)
            let x = pose.tips.reduce(0) { $0 + $1.x } / n, y = pose.tips.reduce(0) { $0 + $1.y } / n
            hand.center = CGPoint(x: x + height * 0.6, y: y + height)
        }
        CATransaction.commit()
    }

    /// The hand is done: everything goes back to where it was, and it is the turn of the reader.
    private func finishShow() {
        let step = desk.state.step
        endShow()
        reset(step)
        again.schedule(afterMs: 9000) { [weak self] in
            guard let self, !self.fingers.active, !Skin.isCalm else { return }
            self.startShow()
        }
    }

    private func endShow() {
        again.cancel()
        clock?.invalidate()
        clock = nil
        script = nil
        for hand in hands { hand.removeFromSuperview() }
        hands = []
        guard desk.rehearsing else { return }
        fingers.reset()
        // Before the rehearsal is over: a layout that still finds the picture enlarged would count as the reader's zoom.
        view.zoomAt(Double(bounds.midX), Double(bounds.midY), factor: 0.01)
        desk.rehearsing = false
        onShowing?(false)
    }

    // MARK: Touches

    /// The reader does something, so the hand stops at once.
    func takeOver() {
        again.cancel()
        guard desk.rehearsing else { return }
        let step = desk.state.step
        endShow()
        reset(step)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        takeOver()
        fingers.began(Array(touches), with: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        fingers.moved(Array(touches))
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        fingers.ended(Array(touches))
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        fingers.cancelled()
    }
}

/// A display link keeps its target alive, so the target is not the view itself.
private final class ShowClock: NSObject {
    private weak var stage: PracticeStage?

    init(_ stage: PracticeStage) {
        self.stage = stage
    }

    @MainActor @objc func step(_ link: CADisplayLink) {
        stage?.showFrame()
    }
}

// MARK: The desktop

/// Draws the state of the make-believe desktop, a quarter of its size.
private final class PracticeBoard: UIView {
    static let size = CGSize(width: PracticeDesk.width / 4, height: PracticeDesk.height / 4)

    private let album = UIView()
    private let photos = UIView()
    private let menu = UIView()
    private let cursor = CAShapeLayer()
    private var shown: PracticeDesk.State?

    init() {
        super.init(frame: CGRect(origin: .zero, size: Self.size))
        isUserInteractionEnabled = false
        let rim = paperOutline(size: Self.size, radius: 12)
        layer.shadowPath = rim
        layer.shadowColor = Palette.shade.cgColor
        layer.shadowOpacity = 0.35
        layer.shadowRadius = 4
        layer.shadowOffset = CGSize(width: 0, height: 4)

        let content = UIView(frame: bounds)
        let mask = CAShapeLayer()
        mask.path = rim
        content.layer.mask = mask
        addSubview(content)

        // The landscape without its frames.
        let scene = PaperScene(width: Double(Self.size.width), height: Double(Self.size.height), seed: 3, motif: .boat, open: 2.4)
        let wallpaper = UIImageView(image: PaperPicture.draw(scene))
        wallpaper.frame = bounds
        content.addSubview(wallpaper)
        buildFolder(in: content)
        buildTaskbar(in: content)
        buildWindow(in: content)
        buildMenu(in: content)
        buildCursor(in: content)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    private static func point(_ p: PaperPoint) -> CGPoint { CGPoint(x: p.x / 4, y: p.y / 4) }

    private static func label(_ text: String, size: CGFloat, color: UInt32) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .systemFont(ofSize: size, weight: .bold)
        label.textColor = Palette.rgb(color)
        label.textAlignment = .center
        // Other languages have longer words.
        label.adjustsFontSizeToFitWidth = true
        label.minimumScaleFactor = 0.6
        // Sharp also when the desktop is zoomed.
        label.contentScaleFactor = 6
        return label
    }

    private func buildFolder(in content: UIView) {
        let middle = Self.point(PracticeDesk.folder)
        let folder = UIView(frame: CGRect(x: middle.x - 34, y: middle.y - 34, width: 68, height: 68))
        let back = paperOutline(size: CGSize(width: 60, height: 40), radius: 5, offset: CGPoint(x: 4, y: 4))
        let tab = paperOutline(size: CGSize(width: 26, height: 14), radius: 4, offset: CGPoint(x: 6, y: -2))
        let front = paperOutline(size: CGSize(width: 62, height: 34), radius: 5, offset: CGPoint(x: 3, y: 12))
        folder.layer.addSublayer(CAShapeLayer.paper(tab, fill: Palette.rgb(0xE8A32E), lift: 0.3))
        folder.layer.addSublayer(CAShapeLayer.paper(back, fill: Palette.rgb(0xE8A32E), lift: 0.6))
        folder.layer.addSublayer(CAShapeLayer.paper(front, fill: Palette.rgb(0xFFC24D), lift: 0.4))
        let tag = paperOutline(size: CGSize(width: 40, height: 16), radius: 4, offset: CGPoint(x: 14, y: 50))
        folder.layer.addSublayer(CAShapeLayer.paper(tag, fill: Palette.rgb(0xFFFAF0), lift: 0.2))
        let name = Self.label(t("相片"), size: 11, color: 0x15302D)
        name.frame = CGRect(x: 14, y: 50, width: 40, height: 16)
        folder.addSubview(name)
        content.addSubview(folder)
    }

    private func buildTaskbar(in content: UIView) {
        let bar = CGMutablePath()
        bar.addRect(CGRect(x: -10, y: Self.size.height - 19, width: Self.size.width + 20, height: 40))
        content.layer.addSublayer(CAShapeLayer.paper(bar, fill: Palette.rgb(0x15302D), lift: 0.4))
        for (index, color) in [0x6FD0B4, 0xFFC24D, 0xFF8552, 0xFFFAF0].enumerated() {
            let spot = CGPoint(x: Self.size.width / 2 - 38 + CGFloat(index) * 20, y: Self.size.height - 15)
            let square = paperOutline(size: CGSize(width: 11, height: 11), radius: 3, offset: spot)
            content.layer.addSublayer(CAShapeLayer.paper(square, fill: Palette.rgb(UInt32(color)), lift: 0))
        }
    }

    private func buildWindow(in content: UIView) {
        let size = CGSize(width: PracticeDesk.windowSize.x / 4, height: PracticeDesk.windowSize.y / 4)
        let bar = CGFloat(PracticeDesk.titleHeight / 4)
        album.frame = CGRect(origin: Self.point(PracticeDesk.windowHome), size: size)
        let edge = paperOutline(size: size, radius: 7)
        album.layer.addSublayer(CAShapeLayer.paper(edge, fill: Palette.rgb(0xFFFAF0), lift: 1.4))
        let inside = UIView(frame: CGRect(x: 0, y: bar, width: size.width, height: size.height - bar - 5))
        inside.clipsToBounds = true
        album.addSubview(inside)
        // A gallery that is longer than the album.
        photos.frame = CGRect(x: 0, y: 0, width: size.width, height: inside.bounds.height + CGFloat(PracticeDesk.maxScroll / 4))
        inside.addSubview(photos)
        let width = (size.width - 40) / 3, height = width * 0.625
        for index in 0..<18 {
            let picture = UIImageView(image: PaperPicture.of(hostId: "\(100_000_037 + index * 7_654_321)"))
            picture.frame = CGRect(
                x: 10 + CGFloat(index % 3) * (width + 10),
                y: 10 + CGFloat(index / 3) * (height + 10),
                width: width,
                height: height
            )
            picture.layer.cornerRadius = 3
            picture.clipsToBounds = true
            photos.addSubview(picture)
        }
        let title = paperOutline(size: CGSize(width: size.width, height: bar), radius: 7)
        album.layer.addSublayer(CAShapeLayer.paper(title, fill: Palette.rgb(0x0F6A58), lift: 0.4))
        let name = Self.label(t("相片"), size: 12, color: 0xFFFFFF)
        name.frame = CGRect(x: 0, y: 0, width: size.width, height: bar)
        album.addSubview(name)
        album.isHidden = true
        content.addSubview(album)
    }

    private func buildMenu(in content: UIView) {
        let size = CGSize(width: PracticeDesk.menuSize.x / 4, height: PracticeDesk.menuSize.y / 4)
        menu.frame = CGRect(origin: .zero, size: size)
        menu.layer.addSublayer(CAShapeLayer.paper(paperOutline(size: size, radius: 7), fill: Palette.rgb(0xFFFAF0), lift: 1.6))
        for (index, text) in [t("開啟"), t("複製"), t("內容")].enumerated() {
            let row = Self.label(text, size: 12, color: 0x15302D)
            row.textAlignment = .left
            row.frame = CGRect(x: 14, y: 5 + CGFloat(index) * 24, width: size.width - 20, height: 24)
            menu.addSubview(row)
        }
        menu.isHidden = true
        content.addSubview(menu)
    }

    private func buildCursor(in content: UIView) {
        let path = CGMutablePath()
        let corners: [(CGFloat, CGFloat)] = [(0, 0), (0, 17), (4, 13.4), (6.8, 19.4), (9.8, 18), (7, 12.2), (12.4, 12)]
        for (index, corner) in corners.enumerated() {
            let point = CGPoint(x: corner.0, y: corner.1)
            if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        cursor.path = path
        cursor.fillColor = Palette.rgb(0xFFFFFF).cgColor
        cursor.strokeColor = Palette.rgb(0x15302D).cgColor
        cursor.lineWidth = 1.4
        cursor.shadowPath = path
        cursor.shadowColor = Palette.shade.cgColor
        cursor.shadowOpacity = 0.5
        cursor.shadowRadius = 1.2
        cursor.shadowOffset = CGSize(width: 0, height: 2)
        content.layer.addSublayer(cursor)
    }

    func show(_ state: PracticeDesk.State) {
        let before = shown
        shown = state
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        cursor.position = Self.point(state.cursor)
        let press: CGFloat = state.pressed ? 0.86 : 1
        cursor.setAffineTransform(CGAffineTransform(scaleX: press, y: press))
        CATransaction.commit()
        album.center = CGPoint(
            x: (state.window.x + PracticeDesk.windowSize.x / 2) / 4,
            y: (state.window.y + PracticeDesk.windowSize.y / 2) / 4
        )
        photos.frame.origin.y = -CGFloat(state.scrolled / 4)
        album.isHidden = !state.windowOpen
        if let corner = state.menu { menu.frame.origin = Self.point(corner) }
        menu.isHidden = state.menu == nil
        // What a click opens stands up from the paper; what a step begins with is simply there.
        guard let before, before.step == state.step else { return }
        if state.windowOpen, !before.windowOpen { pop(album) }
        if state.menu != nil, before.menu == nil { pop(menu) }
    }

    private func pop(_ sheet: UIView) {
        guard !Skin.isCalm else { return }
        sheet.transform = CGAffineTransform(scaleX: 0.6, y: 0.6)
        UIView.animate(
            withDuration: 0.28,
            delay: 0,
            usingSpringWithDamping: 0.7,
            initialSpringVelocity: 0.4,
            options: [.allowUserInteraction],
            animations: { sheet.transform = .identity }
        )
    }
}
