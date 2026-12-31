import Foundation

/// Port of packages/paper/src/hand.ts.
public struct PaperHandPart: Equatable, Sendable {
  public enum Tone: String, Sendable { case skin, shade, nail, cuff, cuff2 }
  public var path: PaperPath
  public var tone: Tone
}

public enum PaperHand {
  /// Where the finger tips are; (0, 0) is the tip of the pointing finger, or the middle of several.
  public static func tips(_ fingers: Int) -> [PaperPoint] {
    switch fingers {
    case 1: return [PaperPoint(0, 0)]
    case 2: return [PaperPoint(-13, 3), PaperPoint(13, -3)]
    default: return [PaperPoint(-25, 9), PaperPoint(0, 0), PaperPoint(25, 3)]
    }
  }

  /// A hand cut from paper, seen from above; the arm leaves towards the lower right. `fingers` (1...3) touch the screen.
  public static func parts(_ fingers: Int) -> [PaperHandPart] {
    func pt(_ x: Double, _ y: Double) -> PaperPoint { PaperPoint(x, y) }
    // Arm and sleeve first, then the palm over it, the curled fingers and the pointing ones on top.
    let palm: [PaperPoint] = [pt(-20, 74), pt(2, 56), pt(34, 54), pt(57, 72), pt(66, 104), pt(54, 134), pt(24, 138), pt(-4, 118)]
    var parts = [
      PaperHandPart(path: .capsule(38, 118, 70, 190, 27, 30), tone: .skin),
      PaperHandPart(path: .polygon([pt(26, 158), pt(84, 132), pt(122, 222), pt(62, 250)]), tone: .cuff),
      PaperHandPart(path: .polygon([pt(22, 150), pt(82, 123), pt(91, 145), pt(31, 172)]), tone: .cuff2),
      PaperHandPart(path: .capsule(-14, 92, -31, 62, 13, 11), tone: .shade),
      PaperHandPart(path: .closed(palm), tone: .skin),
    ]
    let roots: [PaperPoint]
    switch fingers {
    case 1: roots = [pt(4, 70)]
    case 2: roots = [pt(-4, 70), pt(18, 66)]
    default: roots = [pt(-8, 72), pt(14, 64), pt(36, 68)]
    }
    for c in [pt(14, 62), pt(32, 64), pt(50, 74)].dropFirst(fingers - 1) {
      parts.append(PaperHandPart(path: .capsule(c.x, c.y, c.x + 5, c.y + 22, 11.5, 10.5), tone: .shade))
    }
    for (tip, root) in zip(tips(fingers), roots) {
      parts.append(PaperHandPart(path: .capsule(root.x, root.y, tip.x + 1, tip.y + 10, 12.5, 10.5), tone: .skin))
      parts.append(PaperHandPart(path: .capsule(tip.x + 0.6, tip.y + 8, tip.x + 0.3, tip.y + 4, 5.6, 5), tone: .nail))
    }
    return parts
  }
}
