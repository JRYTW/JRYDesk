import JRYDeskCore
import SwiftUI

struct ActionsPage: View {
    @ObservedObject var model: AppModel
    let onDone: () -> Void

    private struct Shortcut: Identifiable {
        let id: String
        let keys: String
        let codes: [String]
    }

    private static var windows: [Shortcut] { [
        Shortcut(id: t("開始功能表"), keys: "Win", codes: ["MetaLeft"]),
        Shortcut(id: t("切換視窗"), keys: "Alt+Tab", codes: ["AltLeft", "Tab"]),
        Shortcut(id: t("工作檢視"), keys: "Win+Tab", codes: ["MetaLeft", "Tab"]),
        Shortcut(id: t("顯示桌面"), keys: "Win+D", codes: ["MetaLeft", "KeyD"]),
        Shortcut(id: t("檔案總管"), keys: "Win+E", codes: ["MetaLeft", "KeyE"]),
        Shortcut(id: t("工作管理員"), keys: "Ctrl+Shift+Esc", codes: ["ControlLeft", "ShiftLeft", "Escape"]),
        Shortcut(id: t("關閉視窗"), keys: "Alt+F4", codes: ["AltLeft", "F4"]),
        Shortcut(id: t("截圖"), keys: t("存到「圖片」"), codes: ["MetaLeft", "PrintScreen"]),
    ] }
    private static var editing: [Shortcut] { [
        Shortcut(id: t("複製"), keys: "Ctrl+C", codes: ["ControlLeft", "KeyC"]),
        Shortcut(id: t("貼上"), keys: "Ctrl+V", codes: ["ControlLeft", "KeyV"]),
        Shortcut(id: t("剪下"), keys: "Ctrl+X", codes: ["ControlLeft", "KeyX"]),
        Shortcut(id: t("復原"), keys: "Ctrl+Z", codes: ["ControlLeft", "KeyZ"]),
        Shortcut(id: t("全選"), keys: "Ctrl+A", codes: ["ControlLeft", "KeyA"]),
    ] }

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            security
            if model.state.permissions.input {
                group(t("視窗"), Self.windows)
                group(t("編輯"), Self.editing)
            }
            if model.state.permissions.system {
                VStack(alignment: .leading, spacing: 10) {
                    SheetTitle(t("電腦電源"))
                    PowerButtons(model: model, onDone: onDone)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var security: some View {
        if model.state.can(.sas, \.input) {
            Button("Ctrl+Alt+Del") {
                model.session.system(.sas)
                onDone()
            }
            .buttonStyle(PaperButtonStyle())
            .accessibilityIdentifier("sas")
        }
    }

    private func group(_ title: String, _ shortcuts: [Shortcut]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SheetTitle(title)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 136), spacing: 12)], spacing: 12) {
                ForEach(shortcuts) { shortcut in
                    button(shortcut)
                }
            }
        }
    }

    private func button(_ shortcut: Shortcut) -> some View {
        Button {
            model.session.input.combo(shortcut.codes)
            onDone()
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(shortcut.id)
                    .font(.body.weight(.semibold))
                Text(shortcut.keys)
                    .font(.caption)
                    .foregroundColor(.pdMuted)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
        }
        .buttonStyle(PaperCardStyle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: Power

struct PowerButtons: View {
    let model: AppModel
    let onDone: () -> Void
    @State private var asking: SystemAction?

    var body: some View {
        VStack(spacing: 12) {
            row(.lock, symbol: "lock")
            row(.sleep, symbol: "moon")
            row(.restart, symbol: "arrow.clockwise")
            row(.shutdown, symbol: "power")
        }
        .alert(
            t("要將電腦{name}嗎？", ["name": asking.map(Self.name) ?? ""]),
            isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
            presenting: asking
        ) { action in
            Button(Self.name(action), role: .destructive) {
                model.session.system(action)
                onDone()
            }
            Button(t("取消"), role: .cancel) {}
        } message: { action in
            Text(warning(action))
        }
    }

    private func row(_ action: SystemAction, symbol: String) -> some View {
        Button {
            asking = action
        } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol)
                    .foregroundColor(.pdAccent)
                    .frame(width: 28)
                Text(Self.name(action))
                    .font(.body.weight(.medium))
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
        }
        .buttonStyle(PaperCardStyle())
    }

    private static func name(_ action: SystemAction) -> String {
        switch action {
        case .lock: return t("鎖定")
        case .sleep: return t("睡眠")
        case .restart: return t("重新啟動")
        case .shutdown: return t("關機")
        case .sas: return "Ctrl+Alt+Del"
        }
    }

    /// What follows depends on what the computer can do without anyone in front of it.
    private func warning(_ action: SystemAction) -> String {
        let service = model.state.desk.service || model.state.can(.sas)
        let back = model.wakeable(model.state.hostId) == nil
            ? t("之後無法從遠端開機。")
            : t("之後可從清單喚醒。")
        switch action {
        case .lock:
            return service ? t("鎖定後可以從這裡解鎖。") : t("鎖定後要在電腦前解鎖。")
        case .sleep:
            return t("連線會中斷。") + back
        case .restart:
            return t("未儲存的內容會遺失。") + (service ? "" : t("重新開機後要有人登入才能連線。"))
        case .shutdown:
            return t("未儲存的內容會遺失。") + back
        case .sas:
            return ""
        }
    }
}
