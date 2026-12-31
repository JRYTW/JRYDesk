import JRYDeskCore
import UIKit

extension CAShapeLayer {
    /// A cut-out sheet with its shadow on what lies below.
    static func paper(_ path: CGPath, fill: UIColor, lift: CGFloat = 1) -> CAShapeLayer {
        let sheet = CAShapeLayer()
        sheet.path = path
        sheet.fillColor = fill.cgColor
        sheet.shadowPath = path
        sheet.shadowColor = Palette.shade.cgColor
        sheet.shadowOpacity = 0.45
        sheet.shadowOffset = CGSize(width: 0, height: 1 + 2.5 * lift)
        sheet.shadowRadius = 0.6 + 2.4 * lift
        return sheet
    }
}

/// Opens the fan menu. Drag to move it; it settles at the nearest side and fades while nobody needs it.
final class BallButton: UIControl {
    static let side: CGFloat = 58
    private static let gap: CGFloat = 7
    private static let idleAlpha: CGFloat = 0.55
    /// Kept while the app runs: which side, and how far down (0...1).
    static var place = (right: true, y: CGFloat(0.7))

    /// Tapped or held while the menu is closed.
    var onOpen: (() -> Void)?
    /// The finger that held it until the menu opened, from then on.
    var onDrag: ((UILongPressGestureRecognizer) -> Void)?
    /// Tapped while the menu is open.
    var onMore: (() -> Void)?
    /// Where the button may be, in the coordinates of its superview.
    var area = CGRect.zero {
        didSet {
            if area != oldValue, !dragging, !isOpen { settle(animated: false) }
        }
    }
    var unread = 0 {
        didSet { update() }
    }
    /// The fan is open and grows out of this button, which means "more" now.
    private(set) var isOpen = false

    private let face = UIView()
    private let logo = LogoUIView(size: 30, ink: Palette.rgb(0x0A0A0A))
    private let more = UILabel()
    private let badge = UILabel()
    private let idle = DelayedCall()
    private var dragging = false
    private var grip = CGPoint.zero
    private var holds = false

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: Self.side, height: Self.side))
        let edge = CGSize(width: Self.side - 4, height: Self.side - 4)
        let path = paperOutline(size: edge, radius: 27, offset: CGPoint(x: 2, y: 2))
        face.frame = bounds
        face.isUserInteractionEnabled = false
        // The same cream paper by day and night: it lies on the picture of another computer.
        face.layer.addSublayer(CAShapeLayer.paper(path, fill: Palette.rgb(0xFFFFFF), lift: 1.4))
        addSubview(face)

        logo.center = CGPoint(x: Self.side / 2, y: Self.side / 2)
        face.addSubview(logo)

        more.text = t("更多")
        more.font = .systemFont(ofSize: 15, weight: .bold)
        more.textColor = Palette.rgb(0x111111)
        more.textAlignment = .center
        more.frame = bounds
        more.isHidden = true
        face.addSubview(more)

        badge.backgroundColor = Palette.sun
        badge.textColor = Palette.onSun
        badge.font = .monospacedDigitSystemFont(ofSize: 12, weight: .bold)
        badge.textAlignment = .center
        badge.layer.cornerRadius = 10
        badge.clipsToBounds = true
        addSubview(badge)

        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityIdentifier = "open-panel"
        accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: t("移到另一側")) { [weak self] _ in
                guard let self, !self.isOpen else { return false }
                Self.place.right.toggle()
                self.settle(animated: true)
                return true
            },
        ]
        update()
        addTarget(self, action: #selector(tapped), for: .touchUpInside)
        addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragged(_:))))
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
        hold.minimumPressDuration = 0.4
        addGestureRecognizer(hold)
        rest()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override var isHighlighted: Bool {
        didSet {
            wake()
            face.transform = isHighlighted && !Skin.isCalm ? CGAffineTransform(scaleX: 0.94, y: 0.94) : .identity
        }
    }

    override func accessibilityActivate() -> Bool {
        tapped()
        return true
    }

    /// On the right-hand half of its area.
    var isRight: Bool { center.x > area.midX }

    /// Moves to where the fan has room, and back again when it closes.
    func open(at point: CGPoint) {
        isOpen = true
        wake()
        update()
        glide(to: point, animated: true)
    }

    func close() {
        guard isOpen else { return }
        isOpen = false
        update()
        settle(animated: true)
        rest()
    }

    private func update() {
        logo.isHidden = isOpen
        more.isHidden = !isOpen
        badge.isHidden = unread == 0
        badge.text = unread > 99 ? "99+" : "\(unread)"
        let width = max(20, badge.intrinsicContentSize.width + 12)
        badge.frame = CGRect(x: Self.side + 3 - width, y: -3, width: width, height: 20)
        accessibilityLabel = isOpen ? t("更多功能") : t("開啟選單")
        accessibilityValue = unread > 0 ? t("{n} 則未讀訊息", ["n": unread]) : nil
    }

    // MARK: Idle

    private func wake() {
        idle.cancel()
        alpha = 1
        if !isHighlighted, !isOpen, !dragging { rest() }
    }

    private func rest() {
        idle.schedule(afterMs: 3500) { [weak self] in
            guard let self, !self.isOpen, !UIAccessibility.isVoiceOverRunning, Skin.edge == 0 else { return }
            UIView.animate(withDuration: 0.5, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                self.alpha = Self.idleAlpha
            }
        }
    }

    // MARK: Touches

    @objc private func tapped() {
        if isOpen { onMore?() } else { onOpen?() }
    }

    @objc private func held(_ press: UILongPressGestureRecognizer) {
        if press.state == .began {
            holds = !isOpen
            if holds { onOpen?() }
        }
        if holds { onDrag?(press) }
    }

    private var room: CGRect {
        let margin = Self.gap + Self.side / 2
        let inner = area.insetBy(dx: margin, dy: margin)
        return inner.isNull ? CGRect(x: area.midX, y: area.midY, width: 0, height: 0) : inner
    }

    @objc private func dragged(_ pan: UIPanGestureRecognizer) {
        guard let superview, !isOpen else { return }
        let finger = pan.location(in: superview)
        switch pan.state {
        case .began:
            dragging = true
            wake()
            grip = CGPoint(x: center.x - finger.x, y: center.y - finger.y)
        case .changed:
            let room = self.room
            center = CGPoint(
                x: min(room.maxX, max(room.minX, finger.x + grip.x)),
                y: min(room.maxY, max(room.minY, finger.y + grip.y))
            )
        case .ended, .cancelled, .failed:
            dragging = false
            let room = self.room
            let down = room.height > 0 ? (center.y - room.minY) / room.height : 0
            Self.place = (right: isRight, y: min(1, max(0, down)))
            settle(animated: true)
            wake()
        default:
            break
        }
    }

    private func settle(animated: Bool) {
        let room = self.room
        glide(to: CGPoint(x: Self.place.right ? room.maxX : room.minX, y: room.minY + Self.place.y * room.height), animated: animated)
    }

    private func glide(to target: CGPoint, animated: Bool) {
        guard animated, !Skin.isCalm else {
            center = target
            return
        }
        UIView.animate(withDuration: 0.24, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
            self.center = target
        }
    }
}
