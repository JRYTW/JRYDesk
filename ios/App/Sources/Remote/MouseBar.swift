import JRYDeskCore
import SwiftUI

/// What the gestures do, as buttons at the place of the cursor: for those who cannot hold, drag or use several fingers.
struct MouseBar: View {
    let surface: SurfaceView
    let onDone: () -> Void
    @State private var holding = false

    var body: some View {
        Flow(spacing: 4, lineSpacing: 0, alignment: .center) {
            word(t("左鍵")) { surface.click(.left) }
            word(t("雙擊")) { surface.click(.left, times: 2) }
            word(t("右鍵")) { surface.click(.right) }
            word(t("中鍵")) { surface.click(.middle) }
            Button(action: { hold(!holding) }) {
                label(t("按住"))
                    .foregroundColor(holding ? .pdOnAccent : .pdInk)
                    .background(holding ? Color.pdAccent : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(holding ? .isSelected : [])
            HStack(spacing: 0) {
                IconButton(symbol: "chevron.up", label: t("往上捲動"), tint: .pdInk) { surface.scroll(-120) }
                IconButton(symbol: "chevron.down", label: t("往下捲動"), tint: .pdInk) { surface.scroll(120) }
                IconButton(symbol: "plus.magnifyingglass", label: t("放大畫面"), tint: .pdInk) { surface.zoom(1.25) }
                IconButton(symbol: "minus.magnifyingglass", label: t("縮小畫面"), tint: .pdInk) { surface.zoom(1 / 1.25) }
                IconButton(symbol: "xmark", label: t("關閉"), action: onDone)
                    .accessibilityIdentifier("mouse-done")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .foregroundColor(.pdInk)
        .paper(radius: 16, lift: 1.2)
        .environment(\.colorScheme, .dark)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(t("滑鼠按鈕"))
        .skinned()
    }

    private func word(_ title: String, _ run: @escaping () -> Void) -> some View {
        Button {
            hold(false)
            run()
        } label: {
            label(title)
        }
        .buttonStyle(.plain)
    }

    private func label(_ title: String) -> some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 10)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }

    private func hold(_ on: Bool) {
        guard holding != on else { return }
        holding = on
        surface.hold(on)
    }
}
