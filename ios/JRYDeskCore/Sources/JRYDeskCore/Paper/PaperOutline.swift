import Foundation

/// The edge of a sheet or button: a rounded rectangle cut by hand. The same size and seed always give the same edge,
/// so nothing wobbles while the screen is redrawn.
public enum PaperOutline {
  /// `wander` is how far the edge strays from the straight line at most, to either side.
  public static func path(width: Double, height: Double, radius: Double, wander: Double, seed: UInt32) -> PaperPath {
    guard width > 1, height > 1, width.isFinite, height.isFinite else { return .rect(0, 0, max(0, width), max(0, height)) }
    let r = max(2, min(radius, width / 2, height / 2))
    let side = (x: width - 2 * r, y: height - 2 * r)
    let arc = r * .pi / 2
    let total = 2 * (side.x + side.y) + 4 * arc
    // Shorter steps would look torn, longer ones would look drawn with a ruler.
    let step = min(17, max(7, total / 24))

    var rnd = PaperRandom(seed)
    let slow = Wave(length: total, period: 46, &rnd), fast = Wave(length: total, period: 15, &rnd)
    var out: [PaperPoint] = []
    var walked = 0.0
    func add(_ x: Double, _ y: Double, _ nx: Double, _ ny: Double, _ s: Double) {
      let off = (slow.at(s) * 0.68 + fast.at(s) * 0.32) * wander
      out.append(PaperPoint(x + nx * off, y + ny * off))
    }
    // Clockwise from the end of the upper left corner: a side, then the corner after it.
    let corners: [(x: Double, y: Double, a: Double)] = [(width - r, r, -.pi / 2), (width - r, height - r, 0), (r, height - r, .pi / 2), (r, r, .pi)]
    for (i, c) in corners.enumerated() {
      let length = i % 2 == 0 ? side.x : side.y
      let nx = cos(c.a), ny = sin(c.a)
      let n = max(1, Int((length / step).rounded()))
      if length > 0.5 {
        for k in 0..<n {
          let back = length * (1 - Double(k) / Double(n))
          // Along the side towards the corner; the normal points outwards.
          add(c.x + nx * r + ny * back, c.y + ny * r - nx * back, nx, ny, walked + length - back)
        }
      }
      walked += length
      let m = max(2, Int((arc / step).rounded()))
      for k in 0..<m {
        let t = Double(k) / Double(m)
        let a = c.a + t * .pi / 2
        add(c.x + cos(a) * r, c.y + sin(a) * r, cos(a), sin(a), walked + arc * t)
      }
      walked += arc
    }
    return .closed(out)
  }

  /// Smooth noise from -1 to 1 that closes at the end of the outline.
  private struct Wave {
    let knots: [Double]
    let length: Double
    init(length: Double, period: Double, _ rnd: inout PaperRandom) {
      self.length = length
      let count = max(3, Int((length / period).rounded()))
      var list: [Double] = []
      for _ in 0..<count { list.append(rnd.next() * 2 - 1) }
      knots = list
    }
    func at(_ s: Double) -> Double {
      let p = s / length * Double(knots.count)
      let i = Int(p.rounded(.down))
      let t = p - Double(i), k = t * t * (3 - 2 * t)
      return knots[i % knots.count] * (1 - k) + knots[(i + 1) % knots.count] * k
    }
  }
}
