import UIKit

final class LogoUIView: UIView {
    private let letter = CAShapeLayer()
    private let ink: UIColor

    init(size: CGFloat, ink: UIColor) {
        self.ink = ink
        super.init(frame: CGRect(x: 0, y: 0, width: size, height: size))
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        let dot = CAShapeLayer()
        letter.path = LogoGeometry.letter(in: size)
        dot.path = LogoGeometry.dot(in: size)
        dot.fillColor = LogoGeometry.signal.cgColor
        layer.addSublayer(letter)
        layer.addSublayer(dot)
        paint()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    /// Only in a window it is known whether that is dark.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        paint()
    }

    private func paint() {
        letter.fillColor = ink.resolvedColor(with: traitCollection).cgColor
    }
}
