import JRYDeskCore
import SwiftUI
import UIKit

extension PaperPath {
    /// The path in points, moved by `offset`.
    func cgPath(offset: CGPoint = .zero) -> CGPath {
        let path = CGMutablePath()
        add(to: path, offset: offset)
        return path
    }

    func add(to path: CGMutablePath, offset: CGPoint = .zero) {
        func at(_ p: PaperPoint) -> CGPoint { CGPoint(x: CGFloat(p.x) + offset.x, y: CGFloat(p.y) + offset.y) }
        for step in steps {
            switch step {
            case let .move(p): path.move(to: at(p))
            case let .line(p): path.addLine(to: at(p))
            case let .curve(a, b, to): path.addCurve(to: at(to), control1: at(a), control2: at(b))
            case .close: path.closeSubpath()
            }
        }
    }
}

extension PaperSheetPart {
    /// The sheet with its opening.
    var cgPath: CGPath {
        let whole = CGMutablePath()
        path.add(to: whole)
        opening?.add(to: whole)
        return whole
    }
}

func paperOutline(size: CGSize, radius: CGFloat, offset: CGPoint = .zero) -> CGPath {
    let round = max(0, min(radius, size.width / 2, size.height / 2))
    return CGPath(roundedRect: CGRect(origin: offset, size: size), cornerWidth: round, cornerHeight: round, transform: nil)
}

extension View {
    /// A plain card; `lift` 1 and more floats above the page.
    @MainActor
    func paper(_ fill: Color = .pdSurface, radius: CGFloat = 14, lift: CGFloat = 0) -> some View {
        background {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(fill)
                .shadow(color: .black.opacity(lift >= 1 ? 0.18 : 0), radius: 10, x: 0, y: 4)
                .edged(radius)
                .accessibilityHidden(true)
        }
    }

    /// Only visible in high contrast.
    @MainActor
    func edged(_ radius: CGFloat) -> some View {
        overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Color.pdLine, lineWidth: Skin.edge))
    }

    @MainActor
    func fieldBox() -> some View {
        padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .background(Color.pdRaise, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .edged(12)
    }
}

// MARK: Buttons

struct PaperButtonStyle: ButtonStyle {
    enum Kind { case main, go, plain, stop }

    var kind: Kind = .plain
    var wide = true
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 50)
            .foregroundColor(isEnabled ? ink : .pdMuted)
            .background(isEnabled ? fill : .pdRaise, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .edged(14)
            .opacity(configuration.isPressed ? 0.7 : 1)
            .contentShape(Rectangle())
    }

    private var ink: Color {
        switch kind {
        case .main, .go: return .pdOnAccent
        case .plain: return .pdAccent
        case .stop: return .pdDanger
        }
    }

    private var fill: Color {
        switch kind {
        case .main, .go: return .pdAccent
        case .plain: return .pdRaise
        case .stop: return .pdDangerBackground
        }
    }
}

/// Rows, tiles and other cards that act as buttons.
struct PaperCardStyle: ButtonStyle {
    var fill: Color = .pdSurface
    var radius: CGFloat = 14

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(fill, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .edged(radius)
            .opacity(configuration.isPressed ? 0.7 : 1)
            .contentShape(Rectangle())
    }
}

/// A small button on a dark picture.
struct SlipStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundColor(.primary)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(.regularMaterial, in: Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
            .contentShape(Capsule())
    }
}
