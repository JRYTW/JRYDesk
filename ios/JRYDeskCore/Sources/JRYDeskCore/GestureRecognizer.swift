import Foundation

public struct GesturePoint: Equatable, Sendable {
  public var id: Int
  public var x, y: Double
  public init(id: Int, x: Double, y: Double) {
    self.id = id
    self.x = x
    self.y = y
  }
}

public enum GestureAction: Equatable, Sendable {
  /// Sent on touch-up without waiting; a double tap is two taps, the second with count 2 at the first one's position.
  case tap(x: Double, y: Double, count: Int)
  case longPress(x: Double, y: Double)
  /// Three fingers, at the middle of where they came down.
  case threeTap(x: Double, y: Double)
  case move(x: Double, y: Double, dx: Double, dy: Double, dt: Double)
  case moveEnd
  /// dx/dy is the travel that triggered the drag; 0,0 when it was triggered by holding still.
  case dragStart(x: Double, y: Double, dx: Double, dy: Double)
  case dragMove(x: Double, y: Double, dx: Double, dy: Double, dt: Double)
  case dragEnd(x: Double, y: Double, cancelled: Bool)
  /// Three fingers.
  case scrollStart(x: Double, y: Double)
  case scroll(dx: Double, dy: Double)
  /// Velocity in points per ms.
  case scrollEnd(vx: Double, vy: Double)
  /// Two fingers, zooming and panning at once.
  case pinchStart
  case pinch(x: Double, y: Double, scale: Double, dx: Double, dy: Double)
  /// cancelled: a third finger arrived, so this was the beginning of something else and must be undone.
  case pinchEnd(cancelled: Bool)
}

public struct GestureConfig: Sendable {
  public var slop = 10.0
  public var doubleTapMs = 300.0
  public var doubleTapSlop = 40.0
  public var longPressMs = 500.0
  public var multiTapMs = 400.0
  public var scrollSlop = 10.0
  /// Change of distance from which two fingers zoom and not only pan.
  public var pinchSlop = 18.0
  /// Two fingers do nothing for this long, because a third one may be about to land.
  public var settleMs = 70.0
  /// Until this long after the second finger, a third one still turns the gesture into a three-finger one.
  public var joinMs = 260.0
  public init() {}
}

/// Touch gesture recogniser, the same as apps/client/src/input/gestures.ts. Pure: contacts and timestamps in, actions out.
/// The caller must run tick() at nextDeadline() so that a motionless finger can become a long press.
@MainActor public final class GestureRecognizer {
  private enum State {
    case idle
    case one // one finger, undecided
    case second // finger back down right after a tap, undecided
    case moving, dragging
    case multi // several fingers, undecided
    case scroll // three fingers
    case pinch // two fingers
    case drain // finished; ignore everything until all fingers are up
  }
  private struct Contact {
    var id: Int
    var x, y, sx, sy, t: Double
  }
  private struct Tap { var x, y, t: Double; var count: Int }
  private static let velocityWindowMs = 80.0

  private let cfg: GestureConfig
  private var state = State.idle
  /// In the order the fingers came down.
  private var contacts: [Contact] = []
  private var primary = -1
  private var startedAt = 0.0
  private var lastTap: Tap?

  /// When the last finger joined.
  private var joinedAt = 0.0
  /// The distance has changed enough to count.
  private var zooming = false
  private var maxFingers = 0
  private var lifted = false
  private var spoiled = false
  private var startCentre = (x: 0.0, y: 0.0)
  private var startDist = 0.0
  private var centre = (x: 0.0, y: 0.0)
  private var dist = 0.0
  private var samples: [(t: Double, x: Double, y: Double)] = []

  public init(_ config: GestureConfig = GestureConfig()) { cfg = config }

  public var active: Bool { !contacts.isEmpty }

  private func contact(_ id: Int) -> Contact? { contacts.first { $0.id == id } }

  public func nextDeadline() -> Double? { state == .one || state == .second ? startedAt + cfg.longPressMs : nil }

  public func tick(_ t: Double) -> [GestureAction] {
    guard let deadline = nextDeadline(), t >= deadline, let c = contact(primary) else { return [] }
    lastTap = nil
    if state == .one {
      state = .drain
      return [.longPress(x: c.sx, y: c.sy)]
    }
    state = .dragging
    return [.dragStart(x: c.sx, y: c.sy, dx: 0, dy: 0)]
  }

  public func down(_ id: Int, x: Double, y: Double, t: Double) -> [GestureAction] {
    // The same id again means its touch-up was lost.
    var out = contact(id) != nil ? cancel() : tick(t)
    contacts.append(Contact(id: id, x: x, y: y, sx: x, sy: y, t: t))

    switch state {
    case .idle:
      let again = lastTap.map { t - $0.t <= cfg.doubleTapMs && hypot(x - $0.x, y - $0.y) <= cfg.doubleTapSlop } ?? false
      if !again { lastTap = nil }
      state = again ? .second : .one
      primary = id
      startedAt = t
    case .one, .second: enterMulti(t, spoiled: false)
    case .moving:
      out.append(.moveEnd)
      enterMulti(t, spoiled: true)
    case .multi:
      if lifted { state = .drain } else { enterMulti(t, spoiled: spoiled) }
    case .pinch:
      // Three fingers rarely land together; two of them may already have looked like a zoom.
      if contacts.count == 3, t - joinedAt <= cfg.joinMs {
        out.append(.pinchEnd(cancelled: true))
        enterMulti(t, spoiled: true)
      }
    // An extra finger never disturbs a drag or scroll that is under way.
    case .dragging, .scroll, .drain: break
    }
    return out
  }

  /// All contacts that moved in one event go in one call, or two-finger geometry would be judged half-updated.
  public func move(_ points: [GesturePoint], t: Double) -> [GestureAction] {
    var out = tick(t)
    let before = contact(primary)
    for p in points {
      guard let i = contacts.firstIndex(where: { $0.id == p.id }) else { continue }
      contacts[i].x = p.x
      contacts[i].y = p.y
      contacts[i].t = t
    }
    let after = contact(primary)

    switch state {
    case .one, .second:
      guard let c = after else { break }
      let dx = c.x - c.sx, dy = c.y - c.sy
      if hypot(dx, dy) <= cfg.slop { break }
      let dt = max(1, t - startedAt)
      lastTap = nil
      if state == .second {
        state = .dragging
        out.append(.dragStart(x: c.sx, y: c.sy, dx: dx, dy: dy))
        out.append(.dragMove(x: c.x, y: c.y, dx: dx, dy: dy, dt: dt))
      } else {
        state = .moving
        out.append(.move(x: c.x, y: c.y, dx: dx, dy: dy, dt: dt))
      }
    case .moving, .dragging:
      guard let b = before, let a = after, a.x != b.x || a.y != b.y else { break }
      let dt = max(1, t - b.t)
      out.append(state == .moving
        ? .move(x: a.x, y: a.y, dx: a.x - b.x, dy: a.y - b.y, dt: dt)
        : .dragMove(x: a.x, y: a.y, dx: a.x - b.x, dy: a.y - b.y, dt: dt))
    case .multi:
      if contacts.contains(where: { hypot($0.x - $0.sx, $0.y - $0.sy) > cfg.slop * 1.5 }) { spoiled = true }
      if !lifted { decide(&out, t) }
    case .scroll: updateScroll(&out, t)
    case .pinch: updatePinch(&out)
    case .idle, .drain: break
    }
    return out
  }

  public func up(_ id: Int, t: Double) -> [GestureAction] {
    var out = tick(t)
    guard let i = contacts.firstIndex(where: { $0.id == id }) else { return out }
    let c = contacts.remove(at: i)

    switch state {
    case .one:
      lastTap = Tap(x: c.sx, y: c.sy, t: t, count: 1)
      out.append(.tap(x: c.sx, y: c.sy, count: 1))
    case .second:
      var last = lastTap ?? Tap(x: c.sx, y: c.sy, t: t, count: 0)
      last.t = t
      last.count += 1
      lastTap = last
      out.append(.tap(x: last.x, y: last.y, count: last.count))
    case .moving: out.append(.moveEnd)
    case .dragging:
      if id != primary { return out }
      out.append(.dragEnd(x: c.x, y: c.y, cancelled: false))
    case .multi:
      lifted = true
      if !contacts.isEmpty { return out }
      if !spoiled, maxFingers == 3, t - joinedAt <= cfg.multiTapMs { out.append(.threeTap(x: startCentre.x, y: startCentre.y)) }
    case .scroll:
      // More fingers than needed may come and go.
      if i > 2 { return out }
      let v = velocity(t)
      out.append(.scrollEnd(vx: v.x, vy: v.y))
    case .pinch:
      if i > 1 { return out }
      out.append(.pinchEnd(cancelled: false))
    case .idle, .drain: break
    }
    state = contacts.isEmpty ? .idle : .drain
    return out
  }

  /// Touch cancelled, background, disconnect: ends whatever is running and forgets every contact.
  public func cancel() -> [GestureAction] {
    var out: [GestureAction] = []
    let c = contact(primary)
    switch state {
    case .moving: out.append(.moveEnd)
    case .dragging: out.append(.dragEnd(x: c?.x ?? 0, y: c?.y ?? 0, cancelled: true))
    case .scroll: out.append(.scrollEnd(vx: 0, vy: 0))
    case .pinch: out.append(.pinchEnd(cancelled: false))
    case .idle, .one, .second, .multi, .drain: break
    }
    contacts.removeAll()
    lastTap = nil
    state = .idle
    return out
  }

  /// Also called for every further finger, which starts the measuring over.
  private func enterMulti(_ t: Double, spoiled: Bool) {
    state = .multi
    lastTap = nil
    maxFingers = contacts.count
    lifted = false
    self.spoiled = spoiled
    joinedAt = t
    let g = geometry()
    startCentre = (g.x, g.y)
    startDist = g.dist
  }

  /// Middle of the first two or three contacts, and the distance between the first two. Later ones are ignored.
  private func geometry() -> (x: Double, y: Double, dist: Double) {
    let used = contacts.prefix(maxFingers == 2 ? 2 : 3)
    guard used.count >= 2 else { return (centre.x, centre.y, dist) }
    let n = Double(used.count)
    let a = contacts[0], b = contacts[1]
    return (used.reduce(0) { $0 + $1.x } / n, used.reduce(0) { $0 + $1.y } / n, max(10, hypot(a.x - b.x, a.y - b.y)))
  }

  private func decide(_ out: inout [GestureAction], _ t: Double) {
    let g = geometry()
    let travel = hypot(g.x - startCentre.x, g.y - startCentre.y)
    if maxFingers == 3 {
      guard travel > cfg.scrollSlop else { return }
      state = .scroll
      samples = []
      centre = startCentre
      out.append(.scrollStart(x: startCentre.x, y: startCentre.y))
      updateScroll(&out, t)
    } else if maxFingers == 2, t - joinedAt >= cfg.settleMs {
      guard travel > cfg.scrollSlop || abs(g.dist - startDist) > cfg.pinchSlop else { return }
      state = .pinch
      zooming = false
      centre = startCentre
      out.append(.pinchStart)
      updatePinch(&out)
    }
  }

  private func updateScroll(_ out: inout [GestureAction], _ t: Double) {
    let g = geometry()
    let dx = g.x - centre.x, dy = g.y - centre.y
    samples.append((t, g.x, g.y))
    while samples.count > 2, t - samples[0].t > Self.velocityWindowMs { samples.removeFirst() }
    if dx != 0 || dy != 0 { out.append(.scroll(dx: dx, dy: dy)) }
    centre = (g.x, g.y)
  }

  private func updatePinch(_ out: inout [GestureAction]) {
    let g = geometry()
    let dx = g.x - centre.x, dy = g.y - centre.y
    // Fingers that only pan never keep their distance exactly; the picture must not breathe with them.
    if !zooming, abs(g.dist - startDist) > cfg.pinchSlop {
      zooming = true
      dist = g.dist
    }
    let scale = zooming ? g.dist / dist : 1
    if dx != 0 || dy != 0 || scale != 1 { out.append(.pinch(x: g.x, y: g.y, scale: scale, dx: dx, dy: dy)) }
    centre = (g.x, g.y)
    dist = g.dist
  }

  private func velocity(_ t: Double) -> (x: Double, y: Double) {
    // Fingers that rested before lifting do not fling.
    guard let first = samples.first, let last = samples.last, last.t > first.t, t - last.t <= 50 else { return (0, 0) }
    let dt = last.t - first.t
    return ((last.x - first.x) / dt, (last.y - first.y) / dt)
  }
}
