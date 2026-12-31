import JRYDeskCore
import UIKit

/// What the paper hand does to show one step: where its finger tips are at a moment, and whether they touch the glass.
struct HandScript {
    struct Pose {
        var tips: [CGPoint]
        var down: Bool
    }

    let step: PracticeDesk.Step
    let mode: PointerMode
    let stage: CGSize
    /// Where a point of the make-believe desktop is on the stage.
    let onStage: (PaperPoint) -> CGPoint

    /// Seconds. Moving the cursor takes several strokes; the stage stops them once it is there.
    var duration: Double {
        switch step {
        case .move: return mode == .trackpad ? 4.4 : 2
        case .tap: return 1.4
        case .drag, .zoom, .scroll: return 2.3
        case .rightClick: return 2
        case .menu: return 1.7
        }
    }

    func pose(at t: Double) -> Pose {
        let middle = CGPoint(x: stage.width * 0.58, y: stage.height * 0.5)
        switch step {
        case .move:
            guard mode == .trackpad else {
                let to = onStage(PracticeDesk.folder)
                return Pose(tips: [mix(CGPoint(x: middle.x + 70, y: middle.y + 60), to, part(t, 0.35, 1.5))], down: t > 0.3 && t < 1.7)
            }
            let beat = t.truncatingRemainder(dividingBy: 1.1)
            let start = CGPoint(x: middle.x + 40, y: middle.y + 36)
            let end = CGPoint(x: start.x - 105, y: start.y - 68)
            // Forward on the glass, back above it.
            let along = beat < 0.75 ? part(beat, 0.2, 0.68) : 1 - part(beat, 0.8, 1.1)
            return Pose(tips: [mix(start, end, along)], down: beat > 0.15 && beat < 0.75)
        case .tap:
            let at = mode == .touch ? onStage(PracticeDesk.folder) : middle
            return Pose(tips: [at], down: t > 0.45 && t < 0.55)
        case .drag:
            let start = mode == .touch ? onStage(PaperPoint(PracticeDesk.windowHome.x + 300, PracticeDesk.windowHome.y + 60)) : middle
            let moved = part(t, 0.75, 1.5)
            return Pose(tips: [CGPoint(x: start.x - 74 * moved, y: start.y + 46 * moved)], down: t > 0.35 && t < 0.43 || t > 0.58 && t < 1.6)
        case .rightClick:
            let at = mode == .touch ? onStage(PracticeDesk.folder) : middle
            return Pose(tips: [at], down: t > 0.35 && t < 1.2)
        case .zoom:
            let apart = 26 + 62 * CGFloat(part(t, 0.55, 1.4))
            let centre = CGPoint(x: stage.width / 2, y: stage.height * 0.42)
            let tips = [CGPoint(x: centre.x - apart, y: centre.y + apart * 0.3), CGPoint(x: centre.x + apart, y: centre.y - apart * 0.3)]
            return Pose(tips: tips, down: t > 0.35 && t < 1.6)
        case .scroll:
            let y = stage.height * 0.62 - 120 * CGFloat(part(t, 0.5, 1.05))
            let tips = PaperHand.tips(3).map { CGPoint(x: stage.width * 0.55 + CGFloat($0.x), y: y + CGFloat($0.y)) }
            return Pose(tips: tips, down: t > 0.35 && t < 1.05)
        case .menu:
            // Only shown: the menu itself would cover what the text says.
            return Pose(tips: [CGPoint(x: stage.width - 4 - 120 * CGFloat(part(t, 0.4, 1.0)), y: stage.height * 0.4)], down: false)
        }
    }

    /// 0...1 between two moments, soft at both ends.
    private func part(_ t: Double, _ from: Double, _ to: Double) -> CGFloat {
        let x = min(1, max(0, (t - from) / (to - from)))
        return CGFloat(x * x * (3 - 2 * x))
    }

    private func mix(_ a: CGPoint, _ b: CGPoint, _ t: CGFloat) -> CGPoint {
        CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
    }
}

/// A cut-out hand with one or three stretched fingers. Its position is the tip of the pointing finger, or the middle of several.
final class PaperHandView: UIView {
    init(fingers: Int, mirrored: Bool = false) {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
        for part in PaperHand.parts(fingers) {
            let color: UInt32
            switch part.tone {
            case .skin: color = 0xFFF6E4
            case .shade: color = 0xEAD9BA
            case .nail: color = 0xFFD9C4
            case .cuff: color = 0xFF8552
            case .cuff2: color = 0xFFF8E9
            }
            layer.addSublayer(CAShapeLayer.paper(part.path.cgPath(), fill: Palette.rgb(color), lift: part.tone == .nail ? 0 : 0.7))
        }
        layer.setAffineTransform(CGAffineTransform(scaleX: mirrored ? -0.82 : 0.82, y: 0.82))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }
}
