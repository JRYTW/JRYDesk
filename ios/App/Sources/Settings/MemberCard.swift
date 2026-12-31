import JRYDeskCore
import SwiftUI

/// Gold for Pro, platinum for Admin, whatever the theme. As in packages/paper/paper.css.
private struct Metal {
    var line: UIColor
    /// Light, middle and shadow of the square.
    var shine: [UIColor]
    var title: UIColor

    init(_ plan: Plan) {
        switch plan {
        case .free:
            line = Palette.muted
            shine = [Palette.muted, Palette.muted, Palette.muted]
            title = Palette.ink
        case .paid:
            line = Palette.rgb(0xDCC189)
            shine = [Palette.rgb(0xFBF0D3), Palette.rgb(0xD3B574), Palette.rgb(0x83683A)]
            title = Palette.rgb(0xF2E2BD)
        case .admin:
            line = Palette.rgb(0xC3CCD6)
            shine = [Palette.rgb(0xFFFFFF), Palette.rgb(0xB4BFCA), Palette.rgb(0x59636E)]
            title = Palette.rgb(0xEEF3F8)
        }
    }

    static let black = Palette.rgb(0x0B0B0B)

    /// The black of the card with a little of the metal.
    func ground(_ share: Double) -> Color { Color(uiColor: line).opacity(share) }
}

/// The mark of the program, larger than the card: the same as `MEMBER_ART` in packages/paper, on 320 x 200 points.
private struct Letter: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.addLines([
            CGPoint(x: 272, y: -34), CGPoint(x: 362, y: -34), CGPoint(x: 362, y: 266), CGPoint(x: 122, y: 266),
            CGPoint(x: 122, y: 116), CGPoint(x: 212, y: 116), CGPoint(x: 212, y: 176), CGPoint(x: 272, y: 176),
        ])
        path.closeSubpath()
        return path.applying(CGAffineTransform(scaleX: rect.width / 320, y: rect.width / 320))
    }
}

private struct Dot: Shape {
    func path(in rect: CGRect) -> Path {
        Path(CGRect(x: 122, y: -34, width: 90, height: 90)).applying(CGAffineTransform(scaleX: rect.width / 320, y: rect.width / 320))
    }
}

/// Which plan, like the card of a club. Dark like the stage, whatever the theme; the free one is plain.
struct MemberCard: View {
    let plan: Plan
    let holder: String
    let note: String

    private var ink: Color { plan == .free ? .pdInk : Color(uiColor: Palette.rgb(0xF7F7F7)) }

    var body: some View {
        let metal = Metal(plan)
        let line = Color(uiColor: metal.line)
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "JRYDesk").font(.footnote.weight(.semibold))
            Spacer(minLength: 24)
            Text(verbatim: plan.name)
                .font(.system(size: 40, weight: .light))
                .foregroundColor(Color(uiColor: metal.title))
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: holder).lineLimit(1)
                Spacer()
                Text(verbatim: note).lineLimit(1).layoutPriority(1)
            }
            .font(.caption)
            .opacity(0.78)
        }
        .foregroundColor(ink)
        .padding(EdgeInsets(top: 18, leading: 20, bottom: 16, trailing: 20))
        .frame(maxWidth: 340, minHeight: 200)
        .background {
            ZStack {
                if plan == .free {
                    Color.pdRaise
                } else {
                    Color(uiColor: Metal.black)
                    LinearGradient(stops: [
                        Gradient.Stop(color: metal.ground(0.15), location: 0),
                        Gradient.Stop(color: metal.ground(0), location: 0.48),
                        Gradient.Stop(color: metal.ground(0.09), location: 1),
                    ], startPoint: .topLeading, endPoint: .bottomTrailing)
                }
                Group {
                    Letter().fill(LinearGradient(stops: [
                        Gradient.Stop(color: line.opacity(0.5), location: 0),
                        Gradient.Stop(color: line.opacity(0.1), location: 0.42),
                        Gradient.Stop(color: line.opacity(0.34), location: 0.74),
                        Gradient.Stop(color: line.opacity(0.14), location: 1),
                    ], startPoint: UnitPoint(x: 0.38, y: -0.17), endPoint: UnitPoint(x: 1.13, y: 1.33)))
                    Letter().stroke(line.opacity(0.5), lineWidth: 0.7)
                    Dot().fill(LinearGradient(colors: metal.shine.map { Color(uiColor: $0) }, startPoint: UnitPoint(x: 0.38, y: -0.17), endPoint: UnitPoint(x: 0.66, y: 0.28)))
                }
                .opacity(plan == .free ? 0.4 : 1)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(line.opacity(0.38), lineWidth: 1))
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("plan")
    }
}

/// The plan next to a name.
struct PlanBadge: View {
    let plan: Plan

    var body: some View {
        if plan == .free {
            Text(verbatim: plan.name).font(.caption2).foregroundColor(.pdMuted)
        } else {
            let metal = Color(uiColor: Metal(plan).line)
            Text(verbatim: plan.name)
                .font(.caption2.weight(.semibold))
                .foregroundColor(metal)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(Color(uiColor: Metal.black), in: RoundedRectangle(cornerRadius: 4))
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(metal.opacity(0.4), lineWidth: 1))
        }
    }
}
