import JRYDeskCore
import SwiftUI

// MARK: Choices

struct ChoiceRow: View {
    let title: String
    let note: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.body.weight(.semibold))
                    Text(note)
                        .font(.footnote)
                        .multilineTextAlignment(.leading)
                        .foregroundColor(selected ? .pdOnAccent : .pdMuted)
                }
                Spacer(minLength: 0)
                if selected {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.bold))
                }
            }
            .foregroundColor(selected ? .pdOnAccent : .pdInk)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(minHeight: 62)
        }
        .buttonStyle(PaperCardStyle(fill: selected ? .pdAccent : .pdSurface, radius: 14))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

struct DisplayPage: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(spacing: 12) {
            ForEach(Array(model.state.displays.enumerated()), id: \.element.id) { index, display in
                ChoiceRow(
                    title: display.name.isEmpty ? t("螢幕 {n}", ["n": index + 1]) : display.name,
                    note: "\(display.width) × \(display.height)" + (display.primary ? " · " + t("主螢幕") : ""),
                    selected: display.id == model.state.activeDisplayId
                ) {
                    model.session.setDisplay(display.id)
                }
            }
        }
    }
}

struct QualityPage: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(spacing: 12) {
            ForEach(QualityPreset.allCases.filter { $0 != .auto || model.state.can(.auto) }, id: \.self) { quality in
                ChoiceRow(title: quality.name, note: note(quality), selected: model.state.quality == quality) {
                    model.session.setQuality(quality)
                }
            }
        }
    }

    private func note(_ quality: QualityPreset) -> String {
        switch quality {
        case .auto: return t("依網路調整")
        case .smooth: return t("反應最快")
        case .balanced: return t("一般使用")
        case .sharp: return t("文字最清楚")
        }
    }
}

extension QualityPreset {
    var name: String {
        switch self {
        case .auto: return t("自動")
        case .smooth: return t("流暢")
        case .balanced: return t("平衡")
        case .sharp: return t("清晰")
        }
    }
}

// MARK: Black screen

/// What the people in front of the computer will see, before it happens.
struct PrivacyPage: View {
    @ObservedObject var model: AppModel
    let onDone: () -> Void

    var body: some View {
        let on = model.state.privacy
        VStack(alignment: .leading, spacing: 14) {
            SheetTitle(on ? t("電腦的螢幕現在是黑的") : t("要讓電腦的螢幕變黑嗎？"))
            Text(t("電腦前的人看不到畫面，滑鼠和鍵盤也會暫停。"))
            Text(t("按住 Esc 3 秒可結束。"))
            Button(on ? t("恢復螢幕") : t("開啟黑屏")) {
                model.session.setPrivacy(!on)
                onDone()
            }
            .buttonStyle(PaperButtonStyle(kind: on ? .main : .go))
            .padding(.top, 6)
            .accessibilityIdentifier("privacy")
        }
        .font(.callout)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: Pointer

struct ModePicker: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(spacing: 12) {
            row(.trackpad, t("滑鼠模式"), t("畫面就是觸控板"))
            row(.touch, t("觸控模式"), t("點哪裡就按哪裡"))
        }
    }

    private func row(_ mode: PointerMode, _ title: String, _ note: String) -> some View {
        ChoiceRow(title: title, note: note, selected: model.prefs.mode == mode) {
            model.store.setPrefs { $0.mode = mode }
        }
    }
}

struct SpeedSlider: View {
    @ObservedObject var model: AppModel

    var body: some View {
        let speed = Binding<Double>(
            get: { model.prefs.speed },
            set: { value in model.store.setPrefs { $0.speed = value } }
        )
        VStack(alignment: .leading, spacing: 4) {
            Text(t("游標速度"))
                .accessibilityHidden(true)
            HStack(spacing: 12) {
                Image(systemName: "tortoise")
                    .foregroundColor(.pdMuted)
                    .accessibilityHidden(true)
                Slider(value: speed, in: 0.5...2, step: 0.1) {
                    Text(t("游標速度"))
                }
                .frame(minHeight: 44)
                Image(systemName: "hare")
                    .foregroundColor(.pdMuted)
                    .accessibilityHidden(true)
            }
        }
    }
}

struct PointerPage: View {
    @ObservedObject var model: AppModel
    let onButtons: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            ModePicker(model: model)
            if model.prefs.mode == .trackpad {
                SpeedSlider(model: model)
            }
            if model.state.permissions.input {
                Button(t("滑鼠按鈕"), action: onButtons)
                    .buttonStyle(PaperButtonStyle(kind: .plain))
                    .accessibilityIdentifier("mouse-buttons")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The heading of a group.
struct SheetTitle: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.headline)
            .accessibilityAddTraits(.isHeader)
    }
}

// MARK: Statistics

struct StatsPage: View {
    @ObservedObject var model: AppModel
    @State private var stats: LinkStats?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            facts
            Toggle(t("常駐顯示連線狀態"), isOn: Binding(
                get: { model.prefs.showStatus },
                set: { on in model.store.setPrefs { $0.showStatus = on } }
            ))
            .tint(.pdAccent)
            .accessibilityIdentifier("show-status")
        }
        .task {
            while !Task.isCancelled {
                stats = await model.readStats()
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 0) {
            if model.state.people.count > 1 {
                SheetTitle(t("連線的人"))
                    .padding(.bottom, 4)
                ForEach(model.state.people) { person in
                    line(person.id == model.state.you ? t("{name}（你）", ["name": person.name]) : person.name, role(person))
                }
                SheetTitle(t("連線品質"))
                    .padding(.top, 22)
                    .padding(.bottom, 4)
            }
            line(t("延遲"), latency)
            line(t("畫面更新"), stats?.fps.map { "\(Int($0.rounded())) fps" })
            line(t("資料速率"), stats?.kbps.map(rate))
            line(t("解析度"), resolution)
            line(t("編碼"), stats?.codec)
            line(t("解碼"), decoder)
            line(t("路徑"), stats?.relayed.map { $0 ? t("經由中繼伺服器") : stats?.lan == true ? t("區域網路") : t("網際網路（直接）") })
            line(t("登入方式"), model.state.verified ? t("密碼") : t("手動接受"))
            if let until = model.state.limitUntil {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    line(t("剩餘時間"), elapsed(until - context.date.timeIntervalSince1970 * 1000))
                }
            }
        }
    }

    private func role(_ person: Person) -> String {
        (person.input ? t("可以操作") : t("僅供觀看")) + (person.recording ? " · " + t("錄影中") : "")
    }

    /// "硬體 (VideoToolbox)"
    private var decoder: String? {
        guard let stats, let hardware = stats.hardware else { return nil }
        return (hardware ? t("硬體") : t("軟體")) + (stats.decoder.map { " (\($0))" } ?? "")
    }

    private var latency: String? {
        guard let rtt = stats?.rttMs ?? model.state.rttMs else { return nil }
        return "\(max(1, Int(rtt.rounded()))) ms"
    }

    private var resolution: String? {
        guard let width = stats?.width, let height = stats?.height, width > 0 else { return nil }
        return "\(width) × \(height)"
    }

    private func rate(_ kbps: Double) -> String {
        kbps >= 1000 ? String(format: "%.1f Mbps", kbps / 1000) : "\(Int(kbps.rounded())) kbps"
    }

    private func line(_ name: String, _ value: String?) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(name)
                    .foregroundColor(.pdMuted)
                Spacer(minLength: 16)
                Text(value ?? "–")
                    .fontWeight(.semibold)
                    .monospacedDigit()
                    .multilineTextAlignment(.trailing)
            }
            .padding(.vertical, 11)
            Rectangle().fill(Color.pdLine).frame(height: 1)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: Help

struct HelpView: View {
    @ObservedObject var model: AppModel
    let onClose: () -> Void
    let onTutorial: () -> Void

    private struct Row: Identifiable {
        let id: String
        let symbol: String
        let meaning: String
    }

    private var rows: [Row] {
        let touch = model.prefs.mode == .touch
        return [
            Row(id: t("單指滑動"), symbol: "hand.draw", meaning: touch ? t("游標跳到手指處並跟著走") : t("移動游標，滑得越快移動越多")),
            Row(id: t("點一下"), symbol: "hand.tap", meaning: t("左鍵")),
            Row(id: t("點兩下"), symbol: "hand.tap.fill", meaning: t("雙擊")),
            Row(id: t("點一下再按住拖"), symbol: "arrow.up.and.down.and.arrow.left.and.right", meaning: t("拖曳")),
            Row(id: t("長按"), symbol: "contextualmenu.and.cursorarrow", meaning: t("右鍵")),
            Row(id: t("雙指開合、移動"), symbol: "arrow.up.left.and.arrow.down.right", meaning: t("縮放、移動畫面")),
            Row(id: t("三指滑動"), symbol: "arrow.up.arrow.down", meaning: t("捲動")),
            Row(id: t("三指點一下"), symbol: "computermouse", meaning: t("中鍵")),
            Row(id: t("從左右邊緣往內滑"), symbol: "rectangle.righthalf.inset.filled.arrow.right", meaning: t("打開選單")),
            Row(id: t("不放手滑到功能上"), symbol: "hand.draw", meaning: t("選那個功能")),
        ]
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    VStack(spacing: 0) {
                        ForEach(rows) { row in
                            line(row, isLast: row.id == rows.last?.id)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 6)
                    .paper()
                    Button(t("練習手勢"), action: onTutorial)
                        .buttonStyle(PaperButtonStyle(kind: .main))
                        .accessibilityIdentifier("help-tutorial")
                    ModePicker(model: model)
                    Button(t("關閉"), action: onClose)
                        .buttonStyle(PaperButtonStyle(kind: .plain))
                        .accessibilityIdentifier("help-done")
                }
                .padding(18)
            }
            .background(Color.pdBackground.ignoresSafeArea())
            .navigationTitle(t("操作說明"))
            .navigationBarTitleDisplayMode(.inline)
        }
        .skinned()
    }

    private func line(_ row: Row, isLast: Bool) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Image(systemName: row.symbol)
                    .foregroundColor(.pdAccent)
                    .frame(width: 28)
                    .accessibilityHidden(true)
                Text(row.id)
                    .fontWeight(.semibold)
                Spacer(minLength: 12)
                Text(row.meaning)
                    .font(.callout)
                    .foregroundColor(.pdMuted)
                    .multilineTextAlignment(.trailing)
            }
            .padding(.vertical, 11)
            if !isLast {
                Rectangle().fill(Color.pdLine).frame(height: 1)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
