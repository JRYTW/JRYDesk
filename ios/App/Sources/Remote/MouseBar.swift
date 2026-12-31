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

/// Under the picture of a phone, where its own keys would be.
struct NavBar: View {
    static let height: CGFloat = 52
    /// A television: with a remote control of its own.
    var tv = false
    var padOpen = false
    let onKey: (NavKey) -> Void
    var onPad: () -> Void = {}

    var body: some View {
        HStack(spacing: 20) {
            key("chevron.backward", t("返回"), .back)
            key("house", t("主畫面"), .home)
            if tv {
                IconButton(symbol: "av.remote", label: t("遙控器"), tint: padOpen ? .accentColor : .white, action: onPad)
            } else {
                key("square.on.square", t("最近使用"), .recents)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func key(_ symbol: String, _ label: String, _ key: NavKey) -> some View {
        IconButton(symbol: symbol, label: label, tint: .white) { onKey(key) }
    }
}

/// Three in a row, as on the remote control that lies in front of a television.
struct TvPad: View {
    static let size = CGSize(width: 218, height: 254)
    let onKey: (NavKey) -> Void

    private var rows: [[(NavKey, String, String)]] {
        [
            [(.lock, "power", t("關閉螢幕")), (.up, "chevron.up", t("上")), (.mute, "speaker.slash", t("靜音"))],
            [(.left, "chevron.left", t("左")), (.ok, "circle.circle", t("確定")), (.right, "chevron.right", t("右"))],
            [(.back, "arrow.uturn.backward", t("返回")), (.down, "chevron.down", t("下")), (.home, "house", t("主畫面"))],
            [(.volumeDown, "speaker.minus", t("降低音量")), (.play, "playpause", t("播放或暫停")), (.volumeUp, "speaker.plus", t("提高音量"))],
        ]
    }

    var body: some View {
        VStack(spacing: 6) {
            ForEach(rows, id: \.[0].0) { row in
                HStack(spacing: 6) {
                    ForEach(row, id: \.0) { key, symbol, label in PadKey(key: key, symbol: symbol, label: label, onKey: onKey) }
                }
            }
        }
        .padding(10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private struct PadKey: View {
        let key: NavKey
        let symbol: String
        let label: String
        let onKey: (NavKey) -> Void
        @State private var again: Task<Void, Never>?

        /// These go on for as long as they are held.
        private static let held: Set<NavKey> = [.up, .down, .left, .right, .volumeUp, .volumeDown]

        var body: some View {
            Image(systemName: symbol)
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(again == nil ? AnyShapeStyle(.primary) : AnyShapeStyle(.white))
                .frame(width: 62, height: 54)
                .background(again == nil ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.tint), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0).onChanged { _ in press() }.onEnded { _ in release() })
                .onDisappear(perform: release)
                .accessibilityElement()
                .accessibilityLabel(label)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { onKey(key) }
        }

        private func press() {
            guard again == nil else { return }
            onKey(key)
            again = Task { @MainActor in
                guard Self.held.contains(key) else { return }
                try? await Task.sleep(nanoseconds: 450_000_000)
                while !Task.isCancelled {
                    onKey(key)
                    try? await Task.sleep(nanoseconds: 110_000_000)
                }
            }
        }

        private func release() {
            again?.cancel()
            again = nil
        }
    }
}
