import JRYDeskCore
import SwiftUI

/// What is in the hand while drawing.
struct DrawingTool: Equatable {
    static var colors: [(String, String)] { [(t("紅色"), "#e5352b"), (t("橘色"), "#ff8a1f"), (t("黃色"), "#ffd21f"), (t("綠色"), "#1fa85a"), (t("藍色"), "#1f6fe5"), (t("黑色"), "#111111")] }
    static var widths: [String] { [t("細"), t("中"), t("粗")] }
    /// Fractions of the height of the display.
    private static let pens = [0.0025, 0.005, 0.01]
    private static let markers = [0.022, 0.035, 0.055]

    /// Remembered while the app runs.
    @MainActor static var last = DrawingTool()

    var color = 0
    var width = 1
    var highlighter = false

    var style: PenStyle {
        PenStyle(color: Self.colors[color].1, width: (highlighter ? Self.markers : Self.pens)[width])
    }
}

/// Pens over the picture. Everyone sees the strokes, because the computer draws them on its own screen.
struct WhiteboardBar: View {
    let pen: Pen
    let onDone: () -> Void
    @State private var tool = DrawingTool.last
    @State private var clearing = false
    @State private var asked = 0

    var body: some View {
        Flow(spacing: 10, lineSpacing: 0, alignment: .center) {
            HStack(spacing: 0) {
                ForEach(DrawingTool.colors.indices, id: \.self) { index in
                    let (name, hex) = DrawingTool.colors[index]
                    spot(name, chosen: tool.color == index) { $0.color = index } content: {
                        Circle()
                            .fill(Palette.hex(hex).color)
                            .overlay(Circle().strokeBorder(Color.white, lineWidth: 2))
                            .frame(width: 26, height: 26)
                    }
                }
            }
            HStack(spacing: 0) {
                ForEach(DrawingTool.widths.indices, id: \.self) { index in
                    spot(DrawingTool.widths[index], chosen: tool.width == index) { $0.width = index } content: {
                        Capsule().frame(width: 24, height: 3 + 4 * CGFloat(index))
                    }
                }
                spot(t("螢光筆"), chosen: tool.highlighter) { $0.highlighter.toggle() } content: {
                    Image(systemName: "highlighter").font(.body.weight(.semibold))
                }
            }
            HStack(spacing: 2) {
                IconButton(symbol: "arrow.uturn.backward", label: t("復原"), tint: .pdInk) { pen.undo() }
                IconButton(symbol: "trash", label: clearing ? t("再按一次清除全部") : t("清除"), tint: clearing ? .pdDanger : .pdInk, action: clear)
                Button(t("完成"), action: onDone)
                    .buttonStyle(PaperButtonStyle(kind: .go, wide: false))
                    .accessibilityIdentifier("board-done")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .foregroundColor(.pdInk)
        .paper(radius: 16, lift: 1.2)
        .environment(\.colorScheme, .dark)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .skinned()
        .accessibilityElement(children: .contain)
        .task(id: asked) {
            guard clearing else { return }
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if !Task.isCancelled { clearing = false }
        }
    }

    private func clear() {
        if clearing { pen.clear() }
        clearing.toggle()
        asked += 1
    }

    private func spot<Content: View>(
        _ name: String, chosen: Bool, _ change: @escaping (inout DrawingTool) -> Void, @ViewBuilder content: () -> Content
    ) -> some View {
        Button {
            change(&tool)
            DrawingTool.last = tool
            pen.style = tool.style
        } label: {
            content()
                .frame(width: 44, height: 44)
                .background(Circle().fill(chosen ? Color.pdAccent.opacity(0.34) : .clear))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}
