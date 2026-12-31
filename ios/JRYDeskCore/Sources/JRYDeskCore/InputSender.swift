import Foundation

/// Orders and coalesces input, and remembers what is held down so that it can always be let go.
@MainActor public final class InputSender {
  private let transmit: (InputMessage) -> Void
  /// True while the channel has a backlog; pointer movement is then held back and merged.
  private let congested: () -> Bool
  private var abs: NormPoint?
  private var rel = (x: 0.0, y: 0.0)
  private var raw = false
  private var wheelAcc = (x: 0.0, y: 0.0)
  private var buttons: [MouseButton] = []
  private var keys: [String] = []
  /// Fingers on the screen of a phone, and where they have gone since.
  private var touched: Set<Int> = []
  private var fingers: [Int: NormPoint] = [:]

  public internal(set) var enabled = true
  /// Merged movement is waiting: call flush() on the next display frame.
  public var onNeedsFlush: (() -> Void)?

  init(transmit: @escaping (InputMessage) -> Void, congested: @escaping () -> Bool) {
    self.transmit = transmit
    self.congested = congested
  }

  public var holding: Bool { !buttons.isEmpty || !keys.isEmpty }

  public var needsFlush: Bool {
    abs != nil || !fingers.isEmpty || [rel.x, rel.y, wheelAcc.x, wheelAcc.y].contains { Swift.abs($0) >= 1 }
  }

  public func move(_ x: Double, _ y: Double) {
    guard enabled, x.isFinite, y.isFinite else { return }
    abs = NormPoint(x: clamp(x, 0, 1), y: clamp(y, 0, 1))
    schedule()
  }

  /// `raw`: for games, see InputMessage.push.
  public func moveBy(_ dx: Double, _ dy: Double, raw: Bool = false) {
    guard enabled, dx.isFinite, dy.isFinite else { return }
    self.raw = raw
    rel.x += dx
    rel.y += dy
    schedule()
  }

  /// One finger on the screen of a phone.
  public func touch(_ id: Int, _ phase: TouchPhase, _ x: Double, _ y: Double) {
    guard phase == .down ? enabled : touched.contains(id) else { return }
    if phase == .move {
      fingers[id] = NormPoint(x: x, y: y)
      return schedule()
    }
    flush(force: true)
    if phase == .down { touched.insert(id) } else { touched.remove(id) }
    transmit(.touch(id: id, phase, x: x, y: y))
  }

  public func wheel(_ dx: Double, _ dy: Double) {
    guard enabled, dx.isFinite, dy.isFinite else { return }
    wheelAcc.x += dx
    wheelAcc.y += dy
    schedule()
  }

  public func button(_ b: MouseButton, down: Bool, at: NormPoint? = nil) {
    if down && !enabled { return }
    if !down && !buttons.contains(b) { return }
    // The button carries its own position, so a pending absolute move is redundant.
    if at != nil { abs = nil }
    // Movement made before the button must arrive before it, even through a backlog.
    flush(force: true)
    buttons.removeAll { $0 == b }
    if down { buttons.append(b) }
    transmit(.button(b, down: down, at: at))
  }

  public func click(_ b: MouseButton, at: NormPoint? = nil) {
    button(b, down: true, at: at)
    button(b, down: false, at: at)
  }

  public func key(_ code: String, down: Bool) {
    if down && !enabled { return }
    if !down && !keys.contains(code) { return }
    flush(force: true)
    if !down { keys.removeAll { $0 == code } }
    else if !keys.contains(code) { keys.append(code) }
    transmit(.key(code: code, down: down))
  }

  public func combo(_ codes: [String]) {
    guard enabled, !codes.isEmpty else { return }
    flush(force: true)
    transmit(.combo(codes))
  }

  public func text(_ s: String) {
    guard enabled else { return }
    flush(force: true)
    var part = String.UnicodeScalarView()
    var units = 0
    for u in s.unicodeScalars {
      let n = u.value > 0xFFFF ? 2 : 1
      if units + n > Limits.maxTextChars {
        transmit(.text(String(part)))
        part = .init()
        units = 0
      }
      part.append(u)
      units += n
    }
    if units > 0 { transmit(.text(String(part))) }
  }

  /// One key of the key row or a shortcut, with the sticky modifiers.
  public func press(_ code: String, sticky: StickyModifiers) {
    combo(sticky.take().map(\.rawValue) + [code])
  }

  /// What KeyboardBuffer produced, with the sticky modifiers.
  public func apply(_ ops: [KeyOp], sticky: StickyModifiers) {
    for op in ops {
      switch op {
      case .press(let code): press(code, sticky: sticky)
      case .text(let s) where s.unicodeScalars.count > 1: text(s)
      case .text(let s):
        if let codes = KeyMap.comboForChar(sticky.take(), s) { combo(codes) } else { text(s) }
      }
    }
  }

  public func releaseAll() {
    dropPending()
    for b in buttons { button(b, down: false) }
    for k in keys.reversed() { key(k, down: false) }
    touched = []
    transmit(.release)
  }

  /// The channel is gone; the host lets go of everything by itself.
  func forget() {
    dropPending()
    buttons.removeAll()
    touched = []
    keys.removeAll()
  }

  /// Sends the merged movement, unless the link has a backlog.
  public func flush() { flush(force: false) }

  private func dropPending() {
    abs = nil
    fingers = [:]
    rel = (0, 0)
    wheelAcc = (0, 0)
  }

  private func schedule() {
    if needsFlush { onNeedsFlush?() }
  }

  private func flush(force: Bool) {
    guard enabled else { return dropPending() }
    if !force && congested() { return }
    for (id, p) in fingers.sorted(by: { $0.key < $1.key }) { transmit(.touch(id: id, .move, x: p.x, y: p.y)) }
    fingers = [:]
    if let p = abs {
      transmit(.move(x: p.x, y: p.y))
      abs = nil
    }
    // Whole numbers only, keeping the remainder, so that slow movement is not lost to rounding.
    let dx = clamp(rel.x, -10_000, 10_000).rounded(.towardZero), dy = clamp(rel.y, -10_000, 10_000).rounded(.towardZero)
    if dx != 0 || dy != 0 {
      transmit(raw ? .push(dx: dx, dy: dy) : .rel(dx: dx, dy: dy))
      rel.x -= dx
      rel.y -= dy
    }
    let wx = clamp(wheelAcc.x, -12_000, 12_000).rounded(.towardZero), wy = clamp(wheelAcc.y, -12_000, 12_000).rounded(.towardZero)
    if wx != 0 || wy != 0 {
      transmit(.wheel(dx: wx, dy: wy))
      wheelAcc.x -= wx
      wheelAcc.y -= wy
    }
  }
}
