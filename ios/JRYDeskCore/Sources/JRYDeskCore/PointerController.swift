import Foundation

/// Turns recognised gestures into remote input and view changes.
@MainActor public final class PointerController {
  /// Taps further than this outside the picture are ignored instead of clicking its edge.
  private static let edgeMargin = 24.0
  /// A drag starts with a press right after a click. Within Windows' double-click distance that press would count as
  /// a double click (maximising the window being dragged), so it is moved out of that distance.
  private static let doubleClickEscapePx = 6.0
  private static let doubleClickMs = 600.0
  /// Further than this from where it should be, the cursor is on another display or was moved by someone else.
  private static let cursorJump = 0.3

  public var mode = PointerMode.trackpad
  public var speed = 1.0
  /// A fling started: call frame(_:) on every display frame while `flinging`.
  public var onNeedsFrame: (() -> Void)?

  private let sender: InputSender
  private let view: ViewTransform
  private let displaySize: () -> (width: Double, height: Double)
  private let takeModifiers: () -> [Modifier]
  private let onTap: ((Double, Double, MouseButton) -> Void)?

  private var lastClick: (x: Double, y: Double, t: Double)?
  private var heldMods: [Modifier] = []
  private var fling: (vx: Double, vy: Double, last: Double)?
  private enum Axis { case x, y }
  private var axis: Axis?
  private var scrolled = (x: 0.0, y: 0.0)
  /// Where the picture was when the current pinch began.
  private var beforePinch: ViewTransform.Place?
  /// Where the cursor of the host is, 0..1: the last thing it said, and what the present movement makes of it.
  private var reported: NormPoint?
  private var cursor: NormPoint?
  private var moving = false
  /// The next movement still has the way in it that made it one.
  private var slack = false
  private var pace: Double?
  /// Where the cursor will be once the host has caught up, 0..1; nil while nothing moves it from here.
  public var onAim: ((NormPoint?) -> Void)?

  /// - Parameters:
  ///   - displaySize: physical pixels of the active display
  ///   - takeModifiers: modifiers to hold during one click or drag
  ///   - onTap: local feedback, in stage points
  public init(sender: InputSender, view: ViewTransform, displaySize: @escaping () -> (width: Double, height: Double),
              takeModifiers: @escaping () -> [Modifier],
              onTap: ((_ x: Double, _ y: Double, _ button: MouseButton) -> Void)? = nil) {
    self.sender = sender
    self.view = view
    self.displaySize = displaySize
    self.takeModifiers = takeModifiers
    self.onTap = onTap
  }

  /// A finger goes this far before it counts as moving. The cursor must not make up for it in one leap.
  private static let slop = GestureConfig().slop
  /// The speed of a finger is measured unevenly, and the cursor must not feel that.
  private static let paceMs = 28.0
  /// Points per ms: slower than this somebody aims.
  private static let aiming = 0.12

  /// Host pixels moved per point of finger travel: fine while aiming, and growing with speed (points per ms).
  static func gain(_ speed: Double, _ base: Double) -> Double {
    base * (speed < aiming ? 0.5 + 0.4 * speed / aiming : 0.9 + min(4, 2.4 * (speed - aiming)))
  }

  public var flinging: Bool { fling != nil }
  public func stopFling() { fling = nil }

  public func handle(_ a: GestureAction, now: Double) {
    switch a {
    case let .tap(x, y, _): click(.left, x, y, now)
    case let .longPress(x, y): click(.right, x, y, now)
    case let .threeTap(x, y): click(.middle, x, y, now)
    case let .move(x, y, dx, dy, dt):
      if !moving { slack = true }
      track(x, y, dx, dy, dt)
    case let .dragStart(x, y, dx, dy):
      slack = dx != 0 || dy != 0
      press(x, y, dx, dy, now)
    case let .dragMove(x, y, dx, dy, dt): track(x, y, dx, dy, dt)
    case let .dragEnd(x, y, cancelled):
      rest()
      sender.button(.left, down: false, at: mode == .touch && !cancelled ? view.toNorm(x, y) : nil)
      releaseModifiers()
    case let .scrollStart(x, y):
      axis = nil
      scrolled = (0, 0)
      if mode == .touch {
        let p = view.toNorm(x, y)
        sender.move(p.x, p.y)
      }
    case let .scroll(dx, dy): scroll(dx, dy)
    case let .scrollEnd(vx, vy):
      stopFling()
      if hypot(vx, vy) >= 0.25 {
        fling = (vx, vy, now)
        onNeedsFrame?()
      }
    case .pinchStart: beforePinch = view.place
    case let .pinch(x, y, scale, dx, dy):
      view.panBy(dx, dy)
      view.zoomAt(x, y, factor: scale)
    case let .pinchEnd(cancelled):
      if cancelled, let beforePinch { view.go(to: beforePinch) }
      beforePinch = nil
    case .moveEnd: rest()
    }
  }

  /// Lets the scrolling glide on. Call before sender.flush().
  public func frame(_ t: Double) {
    guard var f = fling else { return }
    let dt = min(50, max(1, t - f.last))
    let decay = exp(-dt / 325)
    f = (f.vx * decay, f.vy * decay, t)
    if hypot(f.vx, f.vy) < 0.03 { return stopFling() }
    fling = f
    scroll(f.vx * dt, f.vy * dt)
  }

  /// Lets go of everything; use on cancel, background and disconnect.
  public func reset() {
    stopFling()
    heldMods = []
    lastClick = nil
    beforePinch = nil
    rest()
    sender.releaseAll()
  }

  private func rest() {
    moving = false
    slack = false
    pace = nil
    onAim?(nil)
  }

  /// The picture follows the cursor. While the finger moves it, what the host says is late, so only a jump counts.
  public func onHostCursor(x: Double, y: Double, inside: Bool) {
    guard inside else { return }
    reported = NormPoint(x: x, y: y)
    if moving, let c = cursor, max(abs(c.x - x), abs(c.y - y)) < Self.cursorJump { return }
    cursor = reported
    if mode == .trackpad { view.reveal(x, y) }
  }

  /// Pans ahead of the answer of the host, so that the cursor never gets out of sight.
  private func follow(_ dx: Double, _ dy: Double) {
    if !moving { cursor = reported }
    moving = true
    let size = displaySize()
    guard let c = cursor, size.width > 0, size.height > 0 else { return }
    let next = NormPoint(x: clamp(c.x + dx / size.width, 0, 1), y: clamp(c.y + dy / size.height, 0, 1))
    cursor = next
    view.reveal(next.x, next.y)
    onAim?(next)
  }

  private func track(_ x: Double, _ y: Double, _ dx: Double, _ dy: Double, _ dt: Double) {
    if mode == .touch {
      let p = view.toNorm(x, y)
      sender.move(p.x, p.y)
      return
    }
    let base = min(2.2, max(0.7, hostPxPerPoint / 2)) * speed
    let way = hypot(dx, dy), now = way / dt
    let smooth = pace.map { $0 + (now - $0) * (1 - exp(-dt / Self.paceMs)) } ?? now
    pace = smooth
    let g = Self.gain(smooth, base) * (slack ? max(0, 1 - Self.slop / way) : 1)
    slack = false
    sender.moveBy(dx * g, dy * g)
    follow(dx * g, dy * g)
  }

  private func click(_ b: MouseButton, _ x: Double, _ y: Double, _ now: Double) {
    if mode == .touch, !view.contains(x, y, margin: Self.edgeMargin) { return }
    let at = mode == .touch ? view.toNorm(x, y) : nil
    pressModifiers()
    sender.click(b, at: at)
    releaseModifiers()
    lastClick = b == .left ? (at?.x ?? 0, at?.y ?? 0, now) : nil
    onTap?(x, y, b)
  }

  private func press(_ x: Double, _ y: Double, _ dx: Double, _ dy: Double, _ now: Double) {
    let travel = hypot(dx, dy)
    let last = lastClick.flatMap { travel > 0 && now - $0.t < Self.doubleClickMs ? $0 : nil }
    let ux = travel > 0 ? dx / travel * Self.doubleClickEscapePx : 0
    let uy = travel > 0 ? dy / travel * Self.doubleClickEscapePx : 0
    pressModifiers()
    if mode == .trackpad {
      if last != nil { sender.moveBy(ux, uy) }
      sender.button(.left, down: true)
      return
    }
    let size = displaySize()
    var at = view.toNorm(x, y)
    if let last, size.width > 0, size.height > 0,
       hypot((at.x - last.x) * size.width, (at.y - last.y) * size.height) < Self.doubleClickEscapePx {
      at.x = clamp(last.x + ux / size.width, 0, 1)
      at.y = clamp(last.y + uy / size.height, 0, 1)
    }
    sender.button(.left, down: true, at: at)
  }

  private func pressModifiers() {
    heldMods = takeModifiers()
    for m in heldMods { sender.key(m.rawValue, down: true) }
  }
  private func releaseModifiers() {
    for m in heldMods.reversed() { sender.key(m.rawValue, down: false) }
    heldMods = []
  }

  private var hostPxPerPoint: Double {
    let w = view.contentWidth
    return w > 0 ? displaySize().width / w : 1
  }

  private func scroll(_ dx: Double, _ dy: Double) {
    scrolled.x += abs(dx)
    scrolled.y += abs(dy)
    if axis == nil, scrolled.x + scrolled.y > 20 {
      if scrolled.y > scrolled.x * 2 { axis = .y }
      else if scrolled.x > scrolled.y * 2 { axis = .x }
    }
    let k = min(4, max(1.5, hostPxPerPoint))
    // The content follows the fingers, so dragging up scrolls down.
    sender.wheel(axis == .y ? 0 : -dx * k, axis == .x ? 0 : -dy * k)
  }
}
