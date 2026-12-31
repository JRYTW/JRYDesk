import JRYDeskCore
import UIKit

/// Leads the fingers on a view through the recogniser to the pointer, and sends merged movement once per frame.
/// The remote screen and the gesture tutorial share it, so what is learned there is exactly what works here.
@MainActor
final class FingerInput {
    private weak var view: UIView?
    private let pointer: PointerController
    private let input: InputSender
    private let gestures = GestureRecognizer()
    private let deadline = DelayedCall()
    private let pressHaptic = UIImpactFeedbackGenerator(style: .medium)
    private let dragHaptic = UIImpactFeedbackGenerator(style: .light)
    private var frames: CADisplayLink?

    private var touchIds: [ObjectIdentifier: Int] = [:]
    private var nextTouchId = 1
    /// The current touch only stopped a fling, so it must not click.
    private var swallowTap = false

    /// Fingers draw instead of pointing. Two of them still zoom.
    var pen: Pen? {
        willSet { reset() }
    }
    /// The other side is a phone: fingers arrive there as they are.
    var direct = false {
        didSet { if direct != oldValue { reset() } }
    }
    /// Contacts here, and their numbers there.
    private var passed: [ObjectIdentifier: Int] = [:]
    /// From the view to the picture; needed for the pen.
    var toNorm: (CGPoint) -> NormPoint = { _ in NormPoint(x: 0, y: 0) }
    /// The finger that draws.
    private var drawing: (id: Int, since: Double)?
    /// A second finger this soon means that the first one was not going to draw.
    private static let joinMs = 150.0

    init(view: UIView, pointer: PointerController, input: InputSender) {
        self.view = view
        self.pointer = pointer
        self.input = input
        let link = CADisplayLink(target: DisplayLinkTarget(self), selector: #selector(DisplayLinkTarget.step(_:)))
        link.isPaused = true
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        frames = link
        input.onNeedsFlush = { [weak self] in self?.frames?.isPaused = false }
        pointer.onNeedsFrame = { [weak self] in self?.frames?.isPaused = false }
    }

    var active: Bool { gestures.active }

    /// Ends every gesture without its effect.
    func reset() {
        deadline.cancel()
        touchIds = [:]
        _ = gestures.cancel()
        liftPen()
        pointer.reset()
    }

    func shutDown() {
        reset()
        frames?.invalidate()
        frames = nil
        input.onNeedsFlush = nil
        pointer.onNeedsFrame = nil
    }

    fileprivate func step(_ link: CADisplayLink) {
        if pointer.flinging {
            pointer.frame(link.timestamp * 1000)
        }
        input.flush()
        if !pointer.flinging, !input.needsFlush {
            link.isPaused = true
        }
    }

    // MARK: Touches

    private func pass(_ fingers: [UITouch], _ phase: TouchPhase) -> Bool {
        guard direct, pen == nil, let view else { return false }
        for touch in fingers {
            let key = ObjectIdentifier(touch)
            if phase == .down {
                guard let free = (0..<10).first(where: { !passed.values.contains($0) }) else { continue }
                passed[key] = free
            }
            guard let id = passed[key] else { continue }
            let at = toNorm(touch.location(in: view))
            input.touch(id, phase, at.x, at.y)
            if phase == .up { passed[key] = nil }
        }
        return true
    }

    func began(_ fingers: [UITouch], with event: UIEvent?) {
        guard let view, let first = fingers.first else { return }
        if event?.touches(for: view)?.count == fingers.count { passed = [:] }
        if pass(fingers, .down) { return }
        let now = first.timestamp * 1000
        let onView = event?.touches(for: view)?.filter { $0.type != .indirectPointer }.count ?? fingers.count
        if gestures.active, onView == fingers.count {
            // Every contact is new, yet one is still registered: its end was lost.
            run(gestures.cancel(), now)
            touchIds = [:]
        }
        for touch in fingers {
            let id = nextTouchId
            nextTouchId += 1
            touchIds[ObjectIdentifier(touch)] = id
            penDown(id, at: touch.location(in: view), now: now)
            down(id, at: touch.location(in: view), now: now)
        }
    }

    func moved(_ fingers: [UITouch], with event: UIEvent? = nil) {
        guard let view, let first = fingers.first else { return }
        if pass(fingers, .move) { return }
        if let pen, let drawing, let touch = fingers.first(where: { touchIds[ObjectIdentifier($0)] == drawing.id }) {
            // Between two frames the finger was seen more often than once.
            for step in event?.coalescedTouches(for: touch) ?? [touch] {
                let at = toNorm(step.location(in: view))
                pen.move(at.x, at.y)
            }
        }
        let points: [GesturePoint] = fingers.compactMap { touch in
            guard let id = touchIds[ObjectIdentifier(touch)] else { return nil }
            let point = touch.location(in: view)
            return GesturePoint(id: id, x: Double(point.x), y: Double(point.y))
        }
        move(points, now: first.timestamp * 1000)
    }

    func ended(_ fingers: [UITouch]) {
        if pass(fingers, .up) { return }
        for touch in fingers {
            guard let id = touchIds.removeValue(forKey: ObjectIdentifier(touch)) else { continue }
            if drawing?.id == id { liftPen() }
            up(id, now: touch.timestamp * 1000)
        }
    }

    func cancelled() {
        passed = [:]
        touchIds = [:]
        liftPen()
        run(gestures.cancel(), uptimeMs())
        input.releaseAll()
    }

    // MARK: Drawing

    private func penDown(_ id: Int, at point: CGPoint, now: Double) {
        guard let pen else { return }
        if touchIds.count == 1 {
            drawing = (id, now)
            let at = toNorm(point)
            pen.down(at.x, at.y)
        } else if let begun = drawing {
            // A line that has been going on for a while is meant; what a pinch began with is not.
            if now - begun.since < Self.joinMs { pen.cancel() }
            liftPen()
        }
    }

    private func liftPen() {
        guard drawing != nil else { return }
        drawing = nil
        pen?.up()
    }

    // MARK: Contacts, also those of the hand that shows a gesture

    func down(_ id: Int, at point: CGPoint, now: Double) {
        if !gestures.active { swallowTap = pointer.flinging }
        pointer.stopFling()
        run(gestures.down(id, x: Double(point.x), y: Double(point.y), t: now), now)
    }

    func move(_ points: [GesturePoint], now: Double) {
        run(gestures.move(points, t: now), now)
    }

    func up(_ id: Int, now: Double) {
        run(gestures.up(id, t: now), now)
    }

    private func run(_ actions: [GestureAction], _ now: Double) {
        for action in actions {
            if pen != nil, !action.isPinch { continue }
            switch action {
            case .tap, .threeTap:
                if swallowTap { continue }
            case .longPress:
                pressHaptic.impactOccurred()
            case .dragStart:
                dragHaptic.impactOccurred()
            default:
                break
            }
            pointer.handle(action, now: now)
        }
        guard let due = gestures.nextDeadline() else {
            deadline.cancel()
            return
        }
        deadline.schedule(afterMs: due - uptimeMs()) { [weak self] in
            guard let self else { return }
            let t = max(due, uptimeMs())
            self.run(self.gestures.tick(t), t)
        }
    }
}

private extension GestureAction {
    var isPinch: Bool {
        switch self {
        case .pinchStart, .pinch, .pinchEnd: return true
        default: return false
        }
    }
}

/// A display link keeps its target alive, so the target is not the owner itself.
private final class DisplayLinkTarget: NSObject {
    private weak var owner: FingerInput?

    init(_ owner: FingerInput) {
        self.owner = owner
    }

    @MainActor @objc func step(_ link: CADisplayLink) {
        owner?.step(link)
    }
}
