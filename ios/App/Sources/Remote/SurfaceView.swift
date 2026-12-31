import JRYDeskCore
import UIKit

/// The remote picture with everything that touches, mice and hardware keyboards do to it.
final class SurfaceView: UIView {
    let picture: UIView
    let view = ViewTransform()
    /// Set in init, once `self` can be captured.
    private(set) var pointer: PointerController!
    /// Height covered by the keyboard, key row included.
    var keyboardHeight: CGFloat = 0 {
        didSet {
            if keyboardHeight != oldValue { updateStage() }
        }
    }

    /// Room for the keys of a phone under its picture.
    var barHeight: CGFloat = 0 {
        didSet { if barHeight != oldValue { updateStage() } }
    }
    /// The other side is a phone.
    var isDirect: Bool {
        get { fingers.direct }
        set { fingers.direct = newValue }
    }

    /// How long the video needs to show a stroke.
    var echoMs: () -> Double = { 300 }

    private let input: InputSender
    private let ink = InkView()
    /// Where the pointer is going, while the picture still shows where it was.
    private let aim = CAShapeLayer()
    /// The user can do without it.
    var showsAim = true { didSet { if !showsAim { show(aim: nil) } } }
    private var fingers: FingerInput!
    private let keyRepeat = DelayedCall()
    private var mouseButtons: Set<MouseButton> = []
    /// Keys of the hardware keyboard that are down, by HID usage.
    private var heldKeys: [Int: String] = [:]

    init(picture: UIView, input: InputSender, sticky: StickyModifiers, displaySize: @escaping () -> (width: Double, height: Double)?) {
        self.picture = picture
        self.input = input
        super.init(frame: .zero)
        backgroundColor = Palette.stage
        clipsToBounds = true
        isMultipleTouchEnabled = true
        picture.isUserInteractionEnabled = false
        addSubview(picture)
        ink.frame = bounds
        ink.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        ink.isHidden = true
        addSubview(ink)

        aim.path = CGPath(ellipseIn: CGRect(x: -6, y: -6, width: 12, height: 12), transform: nil)
        aim.fillColor = UIColor.white.withAlphaComponent(0.3).cgColor
        aim.strokeColor = UIColor.white.cgColor
        aim.lineWidth = 1.6
        aim.shadowColor = UIColor.black.cgColor
        aim.shadowOpacity = 0.75
        aim.shadowRadius = 1.6
        aim.shadowOffset = .zero
        aim.opacity = 0
        layer.addSublayer(aim)

        isAccessibilityElement = true
        accessibilityLabel = t("遠端畫面")
        accessibilityTraits = .allowsDirectInteraction
        accessibilityIdentifier = "remote-surface"
        accessibilityCustomActions = [
            action(t("左鍵")) { $0.click(.left) },
            action(t("雙擊")) { $0.click(.left, times: 2) },
            action(t("右鍵")) { $0.click(.right) },
            action(t("往上捲動")) { $0.scroll(-120) },
            action(t("往下捲動")) { $0.scroll(120) },
            action(t("放大畫面")) { $0.zoom(1.25) },
            action(t("縮小畫面")) { $0.zoom(1 / 1.25) },
        ]

        let view = self.view
        pointer = PointerController(
            sender: input,
            view: view,
            displaySize: {
                if let size = displaySize() { return size }
                return (width: view.videoWidth > 0 ? view.videoWidth : 1920, height: view.videoHeight > 0 ? view.videoHeight : 1080)
            },
            takeModifiers: { sticky.take() },
            onTap: { [weak self] x, y, button in self?.showRipple(x, y, button) }
        )
        view.onChange = { [weak self] in self?.paint() }
        pointer.onAim = { [weak self] place in self?.show(aim: place) }
        fingers = FingerInput(view: self, pointer: pointer, input: input)
        fingers.toNorm = { view.toNorm(Double($0.x), Double($0.y)) }
        ink.strokes = { [weak self] in
            guard let self, let pen = self.fingers.pen else { return [] }
            return pen.echo(self.echoMs())
        }
        ink.place = { CGRect(x: view.left, y: view.top, width: view.contentWidth, height: view.contentHeight) }
        addPointerRecognizers()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    private func show(aim place: NormPoint?) {
        CATransaction.begin()
        if let place, showsAim {
            CATransaction.setDisableActions(true)
            aim.position = CGPoint(x: view.left + place.x * view.contentWidth, y: view.top + place.y * view.contentHeight)
            aim.opacity = 1
        } else {
            CATransaction.setAnimationDuration(0.2)
            aim.opacity = 0
        }
        CATransaction.commit()
    }

    /// Ends every gesture and lets go of every key and button.
    func releaseAll() {
        keyRepeat.cancel()
        mouseButtons = []
        heldKeys = [:]
        fingers.reset()
    }

    /// With a pen the fingers draw; nil: they point again.
    func setPen(_ pen: Pen?) {
        fingers.pen?.onInk = nil
        fingers.pen = pen
        pen?.onInk = { [weak self] in self?.ink.setNeedsDisplay() }
        ink.isHidden = pen == nil
        ink.setNeedsDisplay()
    }

    func shutDown() {
        setPen(nil)
        releaseAll()
        fingers.shutDown()
        view.onChange = nil
    }

    // MARK: Without gestures

    private func action(_ name: String, _ run: @escaping (SurfaceView) -> Void) -> UIAccessibilityCustomAction {
        UIAccessibilityCustomAction(name: name) { [weak self] _ in
            guard let self else { return false }
            run(self)
            return true
        }
    }

    /// Where the cursor is.
    func click(_ button: MouseButton, times: Int = 1) {
        for _ in 0..<times { input.click(button) }
    }

    /// Holds the left button, so that moving the cursor drags.
    func hold(_ down: Bool) {
        input.button(.left, down: down)
    }

    func scroll(_ by: Double) {
        input.wheel(0, by)
    }

    func zoom(_ by: Double) {
        view.zoomAt(Double(bounds.midX), Double(bounds.midY), factor: by)
    }

    // MARK: Layout

    override func layoutSubviews() {
        super.layoutSubviews()
        updateStage()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        updateStage()
    }

    private func updateStage() {
        guard bounds.width > 0, bounds.height > 0 else { return }
        let safe = safeAreaInsets
        view.setStage(
            width: Double(bounds.width),
            height: Double(bounds.height),
            safe: Insets(top: Double(safe.top), right: Double(safe.right), bottom: Double(safe.bottom + (keyboardHeight > 0 ? 0 : barHeight)), left: Double(safe.left)),
            keyboard: Double(keyboardHeight)
        )
    }

    private func paint() {
        // Zooming only changes the transform, so the video view is not laid out again for every step.
        let size = CGSize(width: view.videoWidth * view.fit, height: view.videoHeight * view.fit)
        if picture.bounds.size != size {
            picture.bounds = CGRect(origin: .zero, size: size)
        }
        picture.transform = CGAffineTransform(scaleX: CGFloat(view.zoom), y: CGFloat(view.zoom))
        picture.center = CGPoint(x: view.left + view.contentWidth / 2, y: view.top + view.contentHeight / 2)
        if !ink.isHidden { ink.setNeedsDisplay() }
    }

    private func showRipple(_ x: Double, _ y: Double, _ button: MouseButton) {
        let ring = UIView(frame: CGRect(x: x - 18, y: y - 18, width: 36, height: 36))
        ring.isUserInteractionEnabled = false
        ring.layer.cornerRadius = 18
        ring.layer.borderWidth = 3
        ring.layer.borderColor = ringColor(button).cgColor
        addSubview(ring)
        let still = Skin.isCalm
        if !still { ring.transform = CGAffineTransform(scaleX: 0.35, y: 0.35) }
        UIView.animate(withDuration: 0.35, delay: 0, options: [.curveEaseOut, .allowUserInteraction], animations: {
            ring.alpha = 0
            if !still { ring.transform = CGAffineTransform(scaleX: 1.15, y: 1.15) }
        }, completion: { _ in
            ring.removeFromSuperview()
        })
    }

    private func ringColor(_ button: MouseButton) -> UIColor {
        switch button {
        case .left: return Palette.stageAccent
        case .right: return Palette.stageSun
        case .middle: return Palette.stageInk
        }
    }

    // MARK: Fingers

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        let (touching, mouse) = sort(touches)
        if let click = mouse.first {
            syncMouse(event?.buttonMask ?? .primary, at: click.location(in: self), pressed: true)
        }
        fingers.began(touching, with: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        let (touching, mouse) = sort(touches)
        if let click = mouse.first {
            let point = click.location(in: self)
            let at = view.toNorm(Double(point.x), Double(point.y))
            input.move(at.x, at.y)
            if let mask = event?.buttonMask, !mask.isEmpty {
                syncMouse(mask, at: point, pressed: false)
            }
        }
        fingers.moved(touching, with: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        let (touching, mouse) = sort(touches)
        if let click = mouse.first {
            releaseMouse(at: click.location(in: self))
        }
        fingers.ended(touching)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        mouseButtons = []
        fingers.cancelled()
    }

    private func sort(_ touches: Set<UITouch>) -> (fingers: [UITouch], mouse: [UITouch]) {
        var fingers: [UITouch] = []
        var mouse: [UITouch] = []
        for touch in touches {
            if touch.type == .indirectPointer {
                mouse.append(touch)
            } else {
                fingers.append(touch)
            }
        }
        return (fingers, mouse)
    }

    // MARK: Mouse and trackpad of an iPad

    private func addPointerRecognizers() {
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:))))

        // Only for the wheel and for trackpads: with no touch types it never sees a finger.
        let scroll = UIPanGestureRecognizer(target: self, action: #selector(scrolled(_:)))
        scroll.allowedScrollTypesMask = .all
        scroll.allowedTouchTypes = []
        addGestureRecognizer(scroll)

        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:)))
        pinch.allowedTouchTypes = []
        addGestureRecognizer(pinch)
    }

    @objc private func hovered(_ hover: UIHoverGestureRecognizer) {
        guard hover.state == .began || hover.state == .changed else { return }
        let point = hover.location(in: self)
        let at = view.toNorm(Double(point.x), Double(point.y))
        input.move(at.x, at.y)
    }

    @objc private func scrolled(_ pan: UIPanGestureRecognizer) {
        guard pan.state == .began || pan.state == .changed else { return }
        let moved = pan.translation(in: self)
        pan.setTranslation(.zero, in: self)
        // The content follows the fingers, while the wheel counts downwards.
        input.wheel(Double(-moved.x) * 1.2, Double(-moved.y) * 1.2)
    }

    @objc private func pinched(_ pinch: UIPinchGestureRecognizer) {
        guard pinch.state == .began || pinch.state == .changed else { return }
        let point = pinch.location(in: self)
        view.zoomAt(Double(point.x), Double(point.y), factor: Double(pinch.scale))
        pinch.scale = 1
    }

    private func syncMouse(_ mask: UIEvent.ButtonMask, at point: CGPoint, pressed: Bool) {
        // A press without a button is a plain click.
        let mask = pressed && mask.isEmpty ? UIEvent.ButtonMask.primary : mask
        let at = view.toNorm(Double(point.x), Double(point.y))
        let buttons: [(MouseButton, UIEvent.ButtonMask)] = [
            (.left, .primary), (.right, .secondary), (.middle, .button(3)),
        ]
        for (button, bit) in buttons {
            let down = mask.contains(bit)
            guard down != mouseButtons.contains(button) else { continue }
            if down {
                mouseButtons.insert(button)
            } else {
                mouseButtons.remove(button)
            }
            input.button(button, down: down, at: at)
        }
    }

    private func releaseMouse(at point: CGPoint) {
        let at = view.toNorm(Double(point.x), Double(point.y))
        for button in mouseButtons {
            input.button(button, down: false, at: at)
        }
        mouseButtons = []
    }

    // MARK: Hardware keyboard

    /// Sends keys as keys and returns the ones that are not for the computer, or that the text field has to turn into text.
    func handle(_ presses: Set<UIPress>, down: Bool, typing: Bool, composing: Bool) -> Set<UIPress> {
        var rest: Set<UIPress> = []
        for press in presses {
            guard let key = press.key else {
                rest.insert(press)
                continue
            }
            let taken = down
                ? keyDown(key, typing: typing, composing: composing)
                : keyUp(key)
            if !taken { rest.insert(press) }
        }
        return rest
    }

    private func keyDown(_ key: UIKey, typing: Bool, composing: Bool) -> Bool {
        let usage = key.keyCode.rawValue
        guard input.enabled, let code = KeyMap.code(forHIDUsage: usage) else { return false }
        let command = key.modifierFlags.contains(.command)
        let physical = KeyMap.isPhysicalKey(
            code: code,
            control: key.modifierFlags.contains(.control),
            command: command,
            composing: composing,
            textFieldFocused: typing
        )
        guard physical else { return false }
        input.key(code, down: true)
        let isModifier = Self.isModifier(code)
        if command && !isModifier {
            // iOS does not reliably report the end of other keys while Command is held.
            input.key(code, down: false)
            return true
        }
        heldKeys[usage] = code
        if !isModifier { repeatKey(code, usage: usage, afterMs: 400) }
        return true
    }

    private func keyUp(_ key: UIKey) -> Bool {
        guard let code = heldKeys.removeValue(forKey: key.keyCode.rawValue) else { return false }
        if !Self.isModifier(code) { keyRepeat.cancel() }
        // Ctrl and Command are the same key over there.
        if !heldKeys.values.contains(code) {
            input.key(code, down: false)
        }
        return true
    }

    /// iOS reports a held key once; Windows expects it again and again.
    private func repeatKey(_ code: String, usage: Int, afterMs ms: Double) {
        keyRepeat.schedule(afterMs: ms) { [weak self] in
            guard let self, self.heldKeys[usage] == code else { return }
            self.input.key(code, down: true)
            self.repeatKey(code, usage: usage, afterMs: 40)
        }
    }

    private static func isModifier(_ code: String) -> Bool {
        ["Control", "Shift", "Alt", "Meta"].contains { code.hasPrefix($0) }
    }
}
