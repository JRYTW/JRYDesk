import JRYDeskCore
import UIKit

/// Fresh strokes above the picture, until the video shows what the computer has drawn.
final class InkView: UIView {
    var strokes: () -> [InkStroke] = { [] }
    /// Where the picture is.
    var place: () -> CGRect = { .zero }
    private let redraw = DelayedCall()

    init() {
        super.init(frame: .zero)
        backgroundColor = .clear
        isUserInteractionEnabled = false
        contentMode = .redraw
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override func draw(_ rect: CGRect) {
        guard !isHidden else { return }
        let strokes = self.strokes()
        let place = self.place()
        for stroke in strokes {
            let path = UIBezierPath()
            path.lineWidth = max(1, stroke.style.width * place.height)
            path.lineCapStyle = .round
            path.lineJoinStyle = .round
            for (index, point) in stroke.points.enumerated() {
                let at = CGPoint(x: place.minX + point.x * place.width, y: place.minY + point.y * place.height)
                if index == 0 { path.move(to: at) } else { path.addLine(to: at) }
                // A dot is a line to where it already is.
                if stroke.points.count == 1 { path.addLine(to: CGPoint(x: at.x + 0.01, y: at.y)) }
            }
            Palette.hex(stroke.style.color).withAlphaComponent(stroke.style.highlighter ? 0.4 : 1).setStroke()
            path.stroke()
        }
        guard !strokes.isEmpty else { return }
        redraw.schedule(afterMs: 16) { [weak self] in self?.setNeedsDisplay() }
    }
}
