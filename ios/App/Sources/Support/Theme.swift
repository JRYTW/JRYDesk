import Combine
import JRYDeskCore
import SwiftUI
import UIKit

/// The look that the user chose, for everything that is on the screen.
@MainActor
final class Skin: ObservableObject {
    static let shared = Skin()

    @Published private(set) var look = Look()
    /// The text size of the system, moved by the one of the app.
    @Published private(set) var typeSize = DynamicTypeSize.large
    private var subscription: AnyCancellable?

    private static let categories: [UIContentSizeCategory] = [
        .extraSmall, .small, .medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge, .accessibilityMedium, .accessibilityLarge,
        .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
    ]

    private init() {
        measure()
        subscription = NotificationCenter.default.publisher(for: UIContentSizeCategory.didChangeNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.measure() }
    }

    func use(_ look: Look) {
        guard look != self.look || Self.current == nil else { return }
        // Before anybody is told, because they ask for the new words and colours at once.
        let language = Language.pick(look.language, system: Locale.preferredLanguages)
        let file = Bundle.main.url(forResource: language.rawValue, withExtension: "json")
        Texts.shared.use(language, dictionary: file.flatMap { try? Data(contentsOf: $0) })
        Palette.use(look)
        Self.current = look
        self.look = look
        measure()
    }

    private static var current: Look?

    var category: UIContentSizeCategory { Self.categories[index] }

    private var index: Int {
        let system = Self.categories.firstIndex(of: UIApplication.shared.preferredContentSizeCategory) ?? 3
        return min(Self.categories.count - 1, max(0, system + look.typeStep))
    }

    /// Again when there is a window: the size of the system may not have been known before.
    func measure() {
        let size = DynamicTypeSize.allCases[index]
        if size != typeSize { typeSize = size }
    }

    var style: UIUserInterfaceStyle {
        switch look.theme {
        case .system: return .unspecified
        case .light: return .light
        case .dark: return .dark
        }
    }

    /// Dates in the language of the app, in the way of the region as long as that is the one of the system.
    var locale: Locale {
        look.language == "system" ? .autoupdatingCurrent : Locale(identifier: look.language)
    }

    /// Nothing moves: the wish of the app or the one of the system.
    static var isCalm: Bool { shared.look.calm || UIAccessibility.isReduceMotionEnabled }

    /// In high contrast paper and table have the same colour, so everything needs an edge.
    static var edge: CGFloat { shared.look.contrast || UIAccessibility.isDarkerSystemColorsEnabled ? 1 : 0 }
}

/// At the root of everything that is presented.
private struct Skinned: ViewModifier {
    @ObservedObject private var skin = Skin.shared

    func body(content: Content) -> some View {
        content
            .foregroundColor(.pdInk)
            .tint(.pdAccent)
            .dynamicTypeSize(skin.typeSize)
    }
}

extension View {
    func skinned() -> some View {
        modifier(Skinned())
    }
}

/// The colours of the look, the same as in the other clients.
enum Palette {
    private struct Paint {
        let background, surface, raise, ink, muted, accent, onAccent, live, danger, dangerBackground, warnBackground, sun, onSun, line, stage, stageSurface, stageKey, stageInk, stageMuted, stageAccent, stageSun, palm: UIColor

        init(_ look: Look) {
            func tones(_ dark: Bool, _ contrast: Bool) -> PaperTones {
                PaperTones(look.colours, dark: dark, contrast: contrast || look.contrast)
            }
            let light = (tones(false, false), tones(false, true)), dark = (tones(true, false), tones(true, true))
            /// The system can ask for more contrast as well.
            func paper(_ make: @escaping (PaperTones) -> UIColor) -> UIColor {
                UIColor { traits in
                    let pair = traits.userInterfaceStyle == .dark ? dark : light
                    return make(traits.accessibilityContrast == .high ? pair.1 : pair.0)
                }
            }
            let calm = StageTones(look.colours, contrast: look.contrast), strong = StageTones(look.colours, contrast: true)
            func lay(_ pick: @escaping (StageTones) -> UInt32) -> UIColor {
                UIColor { traits in rgb(pick(traits.accessibilityContrast == .high ? strong : calm)) }
            }
            background = paper { rgb($0.table) }
            surface = paper { rgb($0.sheet) }
            raise = paper { rgb($0.well) }
            ink = paper { rgb($0.ink) }
            muted = paper { rgb($0.muted) }
            accent = paper { rgb($0.accent) }
            onAccent = paper { rgb($0.onAccent) }
            live = paper { rgb($0.live) }
            danger = paper { rgb($0.danger) }
            dangerBackground = paper { rgb($0.dangerSheet) }
            warnBackground = paper { rgb($0.warnSheet) }
            sun = paper { rgb($0.sun) }
            onSun = paper { rgb($0.onSun) }
            line = paper { rgb($0.edge, alpha: CGFloat($0.edgeAlpha) / 255) }
            stage = rgb(tones(true, false).table)
            stageSurface = lay { $0.surface }
            stageKey = lay { $0.key }
            stageInk = lay { $0.ink }
            stageMuted = lay { $0.muted }
            stageAccent = lay { $0.accent }
            stageSun = lay { $0.sun }
            palm = rgb(tones(false, false).accent)
        }
    }

    private static var paint = Paint(Look())

    @MainActor
    static func use(_ look: Look) {
        paint = Paint(look)
    }

    static var background: UIColor { paint.background }
    static var surface: UIColor { paint.surface }
    /// Wells, and what is out of reach.
    static var raise: UIColor { paint.raise }
    static var ink: UIColor { paint.ink }
    static var muted: UIColor { paint.muted }
    static var line: UIColor { paint.line }
    static var accent: UIColor { paint.accent }
    static var onAccent: UIColor { paint.onAccent }
    /// Live, and the desk of the logo.
    static var live: UIColor { paint.live }
    static var danger: UIColor { paint.danger }
    static var dangerBackground: UIColor { paint.dangerBackground }
    static var warnBackground: UIColor { paint.warnBackground }
    static var sun: UIColor { paint.sun }
    static var onSun: UIColor { paint.onSun }
    static let shade = rgb(0x111111)

    // The remote screen is dark in both appearances.
    static var stage: UIColor { paint.stage }
    static var stageSurface: UIColor { paint.stageSurface }
    static var stageKey: UIColor { paint.stageKey }
    static var stageInk: UIColor { paint.stageInk }
    static var stageMuted: UIColor { paint.stageMuted }
    static var stageAccent: UIColor { paint.stageAccent }
    static var stageSun: UIColor { paint.stageSun }
    /// The palm of the logo on paper that is light by day and night.
    static var palm: UIColor { paint.palm }

    static func rgb(_ hex: UInt32, alpha: CGFloat = 1) -> UIColor {
        let red = CGFloat((hex >> 16) & 0xFF) / 255
        let green = CGFloat((hex >> 8) & 0xFF) / 255
        let blue = CGFloat(hex & 0xFF) / 255
        return UIColor(red: red, green: green, blue: blue, alpha: alpha)
    }

    /// "#rrggbb"
    static func hex(_ text: String) -> UIColor {
        rgb(UInt32(text.dropFirst(), radix: 16) ?? 0)
    }
}

extension Color {
    static var pdBackground: Color { Color(uiColor: Palette.background) }
    static var pdSurface: Color { Color(uiColor: Palette.surface) }
    static var pdRaise: Color { Color(uiColor: Palette.raise) }
    static var pdInk: Color { Color(uiColor: Palette.ink) }
    static var pdMuted: Color { Color(uiColor: Palette.muted) }
    static var pdLine: Color { Color(uiColor: Palette.line) }
    static var pdAccent: Color { Color(uiColor: Palette.accent) }
    static var pdOnAccent: Color { Color(uiColor: Palette.onAccent) }
    /// A dot next to the word. Both can be seen on light and on dark cards.
    static let pdOnline = Color(red: 0.133, green: 0.627, blue: 0.353)
    static let pdOffline = Color(red: 0.898, green: 0.282, blue: 0.302)
    static var pdLive: Color { Color(uiColor: Palette.live) }
    static var pdDanger: Color { Color(uiColor: Palette.danger) }
    static var pdDangerBackground: Color { Color(uiColor: Palette.dangerBackground) }
    static var pdWarnBackground: Color { Color(uiColor: Palette.warnBackground) }
    static var pdSun: Color { Color(uiColor: Palette.sun) }
    static var pdOnSun: Color { Color(uiColor: Palette.onSun) }
    static var pdShade: Color { Color(uiColor: Palette.shade) }
}

extension UIColor {
    var color: Color { Color(uiColor: self) }
}

/// An icon button with a target of at least 44 points.
struct IconButton: View {
    let symbol: String
    let label: String
    var tint: Color = .pdMuted
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundColor(tint)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

// MARK: Logo

/// The mark of the app: a J and the square it controls, as in apps/host/scripts/make-icon.mjs.
enum LogoGeometry {
    static let signal = UIColor(red: 1, green: 75 / 255, blue: 31 / 255, alpha: 1)

    static func letter(in size: CGFloat) -> CGPath { path([(9, 3, 12, 13), (4, 10, 9, 13), (4, 8, 7, 10)], size) }
    static func dot(in size: CGFloat) -> CGPath { path([(4, 3, 7, 6)], size) }

    /// Left, top, right and bottom on the grid of 16; the middle ten steps fill the size.
    private static func path(_ bars: [(CGFloat, CGFloat, CGFloat, CGFloat)], _ size: CGFloat) -> CGPath {
        let path = CGMutablePath(), k = size / 10
        for (left, top, right, bottom) in bars {
            path.addRect(CGRect(x: (left - 3) * k, y: (top - 3) * k, width: (right - left) * k, height: (bottom - top) * k))
        }
        return path
    }
}

struct LogoView: View {
    var size: CGFloat = 34

    var body: some View {
        ZStack {
            Path(LogoGeometry.letter(in: size)).fill(Color.pdInk)
            Path(LogoGeometry.dot(in: size)).fill(Color(uiColor: LogoGeometry.signal))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
