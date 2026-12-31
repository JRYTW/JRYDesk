import Foundation

public struct PenStyle: Equatable, Sendable {
  public static let highlighterWidth = 0.02
  /// #rrggbb
  public var color: String
  /// Fraction of the display height.
  public var width: Double
  public init(color: String, width: Double) {
    self.color = color
    self.width = width
  }
  /// The PC draws it translucent.
  public var highlighter: Bool { width >= Self.highlighterWidth }
}

public struct InkStroke: Equatable, Sendable {
  public var style: PenStyle
  public var points: [NormPoint]
}

/// Strokes on the shared screen: collects points, sends them in batches, and remembers them for a moment, so that the
/// page can show them until the PC's own picture of them arrives.
@MainActor public final class Pen {
  static let batchMs = 40.0
  /// Points closer than this say nothing new.
  static let minStep = 0.0004

  private struct Stroke {
    let id: UInt32
    let style: PenStyle
    var points: [(at: NormPoint, t: Double)] = []
  }

  public var style: PenStyle
  /// There is something to show.
  public var onInk: (() -> Void)?
  private let clock: any CoreScheduler
  private let send: (ControlFromClient) -> Void
  private var drawingId: UInt32?
  private var recent: [Stroke] = []
  private var unsent: [Double] = []
  private var sentAny = false
  private var timer: (any ScheduledJob)?
  private var nextId = UInt32.random(in: .min ... .max)

  init(style: PenStyle, clock: any CoreScheduler, send: @escaping (ControlFromClient) -> Void) {
    self.style = style
    self.clock = clock
    self.send = send
  }

  public var drawing: Bool { drawingId != nil }

  public func down(_ x: Double, _ y: Double) {
    up()
    nextId &+= 1
    drawingId = nextId
    recent.append(Stroke(id: nextId, style: style))
    sentAny = false
    add(x, y)
  }
  public func move(_ x: Double, _ y: Double) {
    guard drawing, let last = recent.last?.points.last?.at, hypot(x - last.x, y - last.y) >= Self.minStep else { return }
    add(x, y)
  }
  public func up() {
    guard drawing else { return }
    flush(end: true)
    drawingId = nil
  }

  /// It was the beginning of something else, such as two fingers.
  public func cancel() {
    guard drawing else { return }
    let sent = sentAny
    if sent { flush(end: true) }
    timer?.cancel()
    timer = nil
    unsent = []
    drawingId = nil
    recent.removeLast()
    if sent { send(.drawUndo) }
    onInk?()
  }

  public func undo() { wipe(.drawUndo) }
  public func clear() { wipe(.drawClear) }
  private func wipe(_ msg: ControlFromClient) {
    up()
    recent = []
    send(msg)
    onInk?()
  }

  /// What the video cannot show yet: everything drawn within the last `ms`.
  public func echo(_ ms: Double) -> [InkStroke] {
    let from = clock.uptime - ms
    recent.removeAll { $0.id != drawingId && ($0.points.last?.t ?? 0) <= from }
    return recent.compactMap { s in
      guard let first = s.points.firstIndex(where: { $0.t > from }) else { return nil }
      // One point more, so that the line joins what is in the video already.
      return InkStroke(style: s.style, points: s.points.dropFirst(max(0, first - 1)).map(\.at))
    }
  }

  private func add(_ x: Double, _ y: Double) {
    func unit(_ v: Double) -> Double { v.isFinite ? (clamp(v, 0, 1) * 1e5).rounded() / 1e5 : 0 }
    let p = NormPoint(x: unit(x), y: unit(y))
    recent[recent.count - 1].points.append((p, clock.uptime))
    unsent += [p.x, p.y]
    if unsent.count >= Limits.maxDrawNumbers { flush(end: false) }
    else if timer == nil { timer = clock.after(Self.batchMs) { [weak self] in self?.flush(end: false) } }
    onInk?()
  }

  private func flush(end: Bool) {
    timer?.cancel()
    timer = nil
    guard drawing, let s = recent.last, end || !unsent.isEmpty else { return }
    send(.draw(id: s.id, color: s.style.color, width: s.style.width, points: unsent, end: end))
    unsent = []
    sentAny = true
  }
}
