import Foundation

public struct PaperPoint: Equatable, Sendable {
  public var x, y: Double
  public init(_ x: Double, _ y: Double) {
    self.x = x
    self.y = y
  }
}

public enum PaperStep: Equatable, Sendable {
  case move(PaperPoint)
  case line(PaperPoint)
  case curve(PaperPoint, PaperPoint, to: PaperPoint)
  case close
}

/// Port of packages/paper/src/shapes.ts: the same numbers, rounded to a tenth in the same way, as steps instead of text.
public struct PaperPath: Equatable, Sendable {
  public private(set) var steps: [PaperStep] = []
  public init() {}

  private static func n(_ v: Double) -> Double { ((v * 10) + 0.5).rounded(.down) / 10 }
  private static func p(_ x: Double, _ y: Double) -> PaperPoint { PaperPoint(n(x), n(y)) }

  mutating func move(_ x: Double, _ y: Double) { steps.append(.move(Self.p(x, y))) }
  mutating func line(_ x: Double, _ y: Double) { steps.append(.line(Self.p(x, y))) }
  mutating func curve(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double, _ x: Double, _ y: Double) {
    steps.append(.curve(Self.p(x1, y1), Self.p(x2, y2), to: Self.p(x, y)))
  }
  mutating func close() { steps.append(.close) }
  public static func + (a: PaperPath, b: PaperPath) -> PaperPath {
    var out = a
    out.steps += b.steps
    return out
  }

  /// Every point of the path, control points included; the outline lies inside their box.
  public var points: [PaperPoint] {
    steps.flatMap { s -> [PaperPoint] in
      switch s {
      case .move(let a), .line(let a): return [a]
      case let .curve(a, b, to): return [a, b, to]
      case .close: return []
      }
    }
  }

  /// The same single closed outline, walked the other way round.
  public var reversed: PaperPath {
    var out = PaperPath()
    var ends: [PaperPoint] = []
    for s in steps {
      switch s {
      case .move(let a), .line(let a), .curve(_, _, let a): ends.append(a)
      case .close: break
      }
    }
    guard let last = ends.last else { return out }
    out.steps.append(.move(last))
    var i = ends.count - 1
    for s in steps.reversed() where i > 0 {
      switch s {
      case .close, .move: continue
      case .line: out.steps.append(.line(ends[i - 1]))
      case let .curve(a, b, _): out.steps.append(.curve(b, a, to: ends[i - 1]))
      }
      i -= 1
    }
    out.steps.append(.close)
    return out
  }

  // MARK: shapes

  /// A smooth closed curve through the points (Catmull-Rom turned into Béziers).
  public static func closed(_ points: [PaperPoint]) -> PaperPath {
    var d = PaperPath()
    guard !points.isEmpty else { return d }
    func at(_ i: Int) -> PaperPoint { points[(i + points.count) % points.count] }
    d.move(at(0).x, at(0).y)
    for i in points.indices { d.catmull(at(i - 1), at(i), at(i + 1), at(i + 2)) }
    d.close()
    return d
  }
  private mutating func catmull(_ p0: PaperPoint, _ p1: PaperPoint, _ p2: PaperPoint, _ p3: PaperPoint) {
    curve(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y)
  }

  public static func polygon(_ points: [PaperPoint]) -> PaperPath {
    var d = PaperPath()
    for (i, q) in points.enumerated() { i == 0 ? d.move(q.x, q.y) : d.line(q.x, q.y) }
    d.close()
    return d
  }
  public static func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> PaperPath {
    polygon([PaperPoint(x, y), PaperPoint(x + w, y), PaperPoint(x + w, y + h), PaperPoint(x, y + h)])
  }
  public static func ellipse(_ cx: Double, _ cy: Double, _ rx: Double, _ ry: Double? = nil) -> PaperPath {
    let ry = ry ?? rx, k = 0.5523
    var d = PaperPath()
    d.move(cx - rx, cy)
    d.curve(cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry)
    d.curve(cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy)
    d.curve(cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry)
    d.curve(cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy)
    d.close()
    return d
  }

  /// Hand-cut opening: an ellipse whose edge wanders.
  static func blob(_ cx: Double, _ cy: Double, _ rx: Double, _ ry: Double, wobble: Double, points: Int, _ rnd: inout PaperRandom) -> PaperPath {
    let start = rnd.next() * .pi * 2
    var list: [PaperPoint] = []
    for i in 0..<points {
      let a = start + Double(i) / Double(points) * .pi * 2
      let r = 1 + (rnd.next() * 2 - 1) * wobble
      list.append(PaperPoint(cx + cos(a) * rx * r, cy + sin(a) * ry * r))
    }
    return closed(list)
  }

  /// Land or water: a wavy upper edge, straight down to the bottom.
  static func ridge(_ w: Double, _ h: Double, top: Double, swing: Double, bumps: Int, _ rnd: inout PaperRandom) -> PaperPath {
    var pts: [PaperPoint] = []
    for i in 0..<(bumps + 3) { pts.append(PaperPoint(Double(i - 1) / Double(bumps) * w, top + (rnd.next() * 2 - 1) * swing)) }
    var d = PaperPath()
    d.move(pts[0].x, h + 40)
    d.line(pts[0].x, pts[0].y)
    for i in 0..<(pts.count - 1) { d.catmull(pts[max(0, i - 1)], pts[i], pts[i + 1], pts[min(pts.count - 1, i + 2)]) }
    d.line(pts[pts.count - 1].x, h + 40)
    d.close()
    return d
  }

  /// A thick line with round ends: fingers, trunks, bars.
  public static func capsule(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double, _ r1: Double, _ r2: Double? = nil) -> PaperPath {
    let r2 = r2 ?? r1
    let length = hypot(x2 - x1, y2 - y1)
    let len = length == 0 ? 1 : length
    let ux = (x2 - x1) / len, uy = (y2 - y1) / len
    let px = -uy, py = ux
    let a = r1 * 4 / 3, b = r2 * 4 / 3
    var d = PaperPath()
    d.move(x1 + px * r1, y1 + py * r1)
    d.curve(x1 + px * r1 - ux * a, y1 + py * r1 - uy * a, x1 - px * r1 - ux * a, y1 - py * r1 - uy * a, x1 - px * r1, y1 - py * r1)
    d.line(x2 - px * r2, y2 - py * r2)
    d.curve(x2 - px * r2 + ux * b, y2 - py * r2 + uy * b, x2 + px * r2 + ux * b, y2 + py * r2 + uy * b, x2 + px * r2, y2 + py * r2)
    d.close()
    return d
  }

  /// Palm frond with cut notches: from the root (x, y), `angle` in radians, drooping by `bend`.
  public static func frond(_ x: Double, _ y: Double, length: Double, width: Double, angle: Double, bend: Double, notches: Int = 6) -> PaperPath {
    func spine(_ t: Double) -> PaperPoint {
      let a = angle + bend * t
      return PaperPoint(x + cos(a) * length * t, y + sin(a) * length * t)
    }
    func side(_ s: Double) -> [PaperPoint] {
      var out: [PaperPoint] = []
      for i in 1...notches {
        let t = Double(i) / Double(notches + 1)
        let half = sin(.pi * min(1, t * 0.92 + 0.08)) * width
        let a = angle + bend * t * 1.6
        let c = spine(t)
        let px = -sin(a) * s, py = cos(a) * s
        // Out to the tip of the leaflet, then back towards the rib.
        out.append(PaperPoint(c.x + px * half + cos(a) * width * 0.35, c.y + py * half + sin(a) * width * 0.35))
        out.append(PaperPoint(c.x + px * half * 0.42 + cos(a) * width * 0.3, c.y + py * half * 0.42 + sin(a) * width * 0.3))
      }
      return out
    }
    return polygon([PaperPoint(x, y)] + side(-1) + [spine(1)] + side(1).reversed())
  }

  /// One leaf of the fan menu: root at (0, 0), pointing up.
  public static func leaf(length: Double, width: Double) -> PaperPath {
    let w = width / 2, l = length
    var d = PaperPath()
    d.move(0, 0)
    d.curve(-w * 0.5, -l * 0.16, -w, -l * 0.36, -w, -l * 0.62)
    d.curve(-w, -l * 0.86, -w * 0.5, -l, 0, -l)
    d.curve(w * 0.5, -l, w, -l * 0.86, w, -l * 0.62)
    d.curve(w, -l * 0.36, w * 0.5, -l * 0.16, 0, 0)
    d.close()
    return d
  }
}

/// mulberry32, as in shapes.ts.
struct PaperRandom {
  private var a: UInt32
  init(_ seed: UInt32) { a = seed }

  mutating func next() -> Double {
    a = a &+ 0x6D2B_79F5
    var t = a
    t = (t ^ (t >> 15)) &* (t | 1)
    t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
    return Double(t ^ (t >> 14)) / 4_294_967_296
  }
}

public enum PaperSeed {
  /// FNV-1a over the UTF-16 units of an id.
  public static func of(_ text: String) -> UInt32 {
    var h: UInt32 = 0x811C_9DC5
    for c in text.utf16 { h = (h ^ UInt32(c)) &* 0x0100_0193 }
    return h
  }
}
