import Foundation

/// Where the leaves of the fan menu go: a half circle that opens away from the side of the screen the palm is at.
public struct FanLayout: Equatable, Sendable {
  public struct Leaf: Equatable, Sendable {
    /// Clockwise turn of a leaf that points up, in radians.
    public var angle: Double
    /// Middle of the icon and its text, which stay upright.
    public var label: PaperPoint
  }
  public static let leafLength = 158.0, leafWidth = 76.0
  /// From the middle leaf to the outermost one.
  private static let spread = 80.0 * .pi / 180
  public static let labelAt = 0.7

  /// Where the palm stands while the fan is open. Near the top or bottom it moves in, so that every leaf has room.
  public var origin: PaperPoint
  public var leaves: [Leaf]
  public var length: Double
  public var width: Double

  /// `area` is what the leaves may cover; `x` and `y` are the middle of the palm; `right` is the side it is at.
  public init(count: Int, x: Double, y: Double, right: Bool, area: (x: Double, y: Double, width: Double, height: Double)) {
    let reach = Self.leafLength + 6
    let scale = max(0.5, min(1, area.height / 2 / reach, area.width / (reach + 40)))
    length = Self.leafLength * scale
    width = Self.leafWidth * scale
    let room = reach * scale
    let top = area.y + room, bottom = area.y + area.height - room
    let centre = PaperPoint(x, top > bottom ? area.y + area.height / 2 : min(bottom, max(top, y)))
    origin = centre
    let at = length * Self.labelAt
    var list: [Leaf] = []
    for i in 0..<count {
      let t = count > 1 ? Double(i) / Double(count - 1) * 2 - 1 : 0
      // From the top to the bottom on either side.
      let fromMiddle = t * Self.spread
      let angle = right ? -.pi / 2 - fromMiddle : .pi / 2 + fromMiddle
      list.append(Leaf(angle: angle, label: PaperPoint(centre.x + sin(angle) * at, centre.y - cos(angle) * at)))
    }
    leaves = list
  }
}

extension FanLayout {
  /// From where to where along a leaf, in parts of its length, a finger is on it. Past its tip it is off the fan again.
  private static let near = 0.28, far = 1.35
  /// Beyond the edge of the outermost leaves.
  private static let margin = 12.0 * .pi / 180

  /// The leaf in the direction of a finger.
  public func leaf(atX x: Double, y: Double) -> Int? {
    let dx = x - origin.x, dy = y - origin.y, away = hypot(dx, dy)
    guard away >= length * Self.near, away <= length * Self.far else { return nil }
    let angle = atan2(dx, -dy)
    let off = leaves.map { abs(remainder($0.angle - angle, 2 * .pi)) }
    guard let least = off.min(), let index = off.firstIndex(of: least) else { return nil }
    let half = leaves.count > 1 ? Self.spread / Double(leaves.count - 1) : Self.spread
    return least <= half + Self.margin ? index : nil
  }
}

extension FanLayout {
  public static let twigSide = 46.0, mostTwigs = 6

  /// Middles of `count` small sheets on an arc beyond the tip of a leaf: what can be chosen there. The first is always on top.
  public func twigs(_ count: Int, on leaf: Int, right: Bool) -> [PaperPoint] {
    guard leaves.indices.contains(leaf) else { return [] }
    let n = min(count, Self.mostTwigs), radius = length + 34
    let step = 2 * asin(min(1, (Self.twigSide / 2 + 3) / radius))
    return (0..<n).map { i in
      let turn = (Double(i) - Double(n - 1) / 2) * step
      let angle = leaves[leaf].angle + (right ? -turn : turn)
      return PaperPoint(origin.x + sin(angle) * radius, origin.y - cos(angle) * radius)
    }
  }

  /// The one under a finger, or next to it.
  static func twig(_ all: [PaperPoint], atX x: Double, y: Double) -> Int? {
    let away = all.map { hypot(x - $0.x, y - $0.y) }
    guard let least = away.min(), least < twigSide * 0.8 else { return nil }
    return away.firstIndex(of: least)
  }
}

/// The finger that opened the fan goes on to a leaf, and picks it by letting go. Times in ms.
public struct FanDrag: Equatable, Sendable {
  /// Sooner than this it was only a flick to open the fan, which stays open.
  public static let flickMs = 220.0
  /// The palm may have moved in under the finger, so that alone chooses nothing.
  static let leastMove = 24.0
  static let trailMs = 80.0
  /// Points per ms.
  static let rush = 0.4

  /// The leaf that would be picked now.
  public private(set) var hot: Int?
  /// The twig of `hot` that would be picked.
  public private(set) var tip: Int?
  /// The leaf whose twigs are out.
  public private(set) var grown: Int?
  private let branches: [Int: [PaperPoint]]
  private let layout: FanLayout
  private let start: PaperPoint
  private let since: Double
  private var now: PaperPoint
  private var moved = false
  /// Where it was a moment ago, and since then.
  private var trail: [Spot]
  private struct Spot: Equatable { var at: PaperPoint, t: Double }

  public init(_ layout: FanLayout, x: Double, y: Double, at t: Double, branches: [Int: [PaperPoint]] = [:]) {
    self.layout = layout
    self.branches = branches
    start = PaperPoint(x, y)
    now = start
    since = t
    trail = [Spot(at: start, t: t)]
  }

  /// Also to be called once `flickMs` are over, for a finger that already rests.
  public mutating func tick(_ t: Double) {
    while trail.count > 1, trail[1].t <= t - Self.trailMs { trail.removeFirst() }
    tip = nil
    guard moved, t - since >= Self.flickMs else { return hot = nil }
    if let grown, let i = FanLayout.twig(branches[grown] ?? [], atX: now.x, y: now.y) { return (hot, tip) = (grown, i) }
    hot = layout.leaf(atX: now.x, y: now.y)
    if let hot { grown = branches[hot] == nil ? nil : hot }
  }

  public mutating func move(x: Double, y: Double, at t: Double) {
    now = PaperPoint(x, y)
    if hypot(x - start.x, y - start.y) >= Self.leastMove { moved = true }
    trail.append(Spot(at: now, t: t))
    tick(t)
  }

  /// The leaf that letting go picks. A finger that is still rushing along only opened the fan.
  public mutating func pick(_ t: Double) -> Int? {
    tick(t)
    guard let from = trail.first, hypot(now.x - from.at.x, now.y - from.at.y) <= Self.rush * max(t - from.t, 1) else { return nil }
    return hot
  }
}
