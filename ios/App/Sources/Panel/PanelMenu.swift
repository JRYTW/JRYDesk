import JRYDeskCore
import SwiftUI

/// The first page of the panel: everything there is, in the four groups that all clients have.
struct PanelMenu: View {
    @ObservedObject var model: AppModel
    let actions: PanelActions
    let onOpen: (PanelPage) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    private var state: SessionState { model.state }
    private var may: Permissions { model.state.permissions }
    private var isPhone: Bool { model.state.can(.touch) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                group(t("操控")) { controls }
                group(t("傳送")) { exchange }
                group(t("畫面")) { picture }
                group(t("這次連線")) { connection }
            }
            .padding(18)
        }
        .background(Color.pdBackground.ignoresSafeArea())
    }

    private func group<Tiles: View>(_ title: String, @ViewBuilder tiles: () -> Tiles) -> some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: typeSize.isAccessibilitySize ? 2 : 4)
        return VStack(alignment: .leading, spacing: 10) {
            SheetTitle(title)
            LazyVGrid(columns: columns, spacing: 12, content: tiles)
        }
    }

    @ViewBuilder
    private var controls: some View {
        Tile(symbol: "keyboard", label: t("鍵盤"), allowed: may.input, action: actions.openKeyboard)
        if !isPhone {
            Tile(
                symbol: model.prefs.mode == .touch ? "hand.tap" : "cursorarrow.motionlines",
                label: t("輸入模式"),
                note: model.prefs.mode == .touch ? t("觸控") : t("滑鼠"),
                allowed: may.input
            ) { onOpen(.pointer) }
            if model.prefs.mode == .trackpad {
                let aim = model.prefs.aim
                Tile(symbol: "smallcircle.filled.circle", label: t("游標圓環"), note: aim ? t("開") : t("關"), allowed: may.input, isOn: aim) {
                    model.store.setPrefs { $0.aim = !aim }
                }
                .accessibilityIdentifier("tile-aim")
            }
            let member = model.account.member
            Tile(symbol: "gamecontroller", label: t("虛擬按鍵"), allowed: may.input, isPro: !member) {
                if member { onOpen(.pads) } else { model.session.toast(t("虛擬按鍵組是 Pro 專屬（PD-611）")) }
            }
            Tile(symbol: "command", label: t("動作"), allowed: PanelPage.actions.isAllowed(by: may)) { onOpen(.actions) }
            Tile(
                symbol: state.audio ? "speaker.wave.2" : "speaker.slash",
                label: t("聲音"),
                note: state.audio ? t("開") : t("關"),
                allowed: may.audio,
                isOn: state.audio
            ) {
                model.session.setAudio(!state.audio)
            }
        }
    }

    @ViewBuilder
    private var exchange: some View {
        Tile(symbol: "doc.on.clipboard", label: t("剪貼簿"), allowed: may.clipboard) { onOpen(.clipboard) }
        if !isPhone {
            Tile(symbol: "folder", label: t("檔案"), allowed: may.files) { onOpen(.files) }
            Tile(symbol: "bubble.left", label: t("聊天"), badge: state.unread) { onOpen(.chat) }
        }
        if state.can(.draw) {
            Tile(symbol: "pencil.tip", label: t("白板"), allowed: may.draw) {
                if let reason = state.drawingBlocked {
                    model.session.toast(reason)
                } else {
                    actions.openBoard()
                }
            }
            .accessibilityIdentifier("tile-board")
        }
    }

    @ViewBuilder
    private var picture: some View {
        Tile(symbol: "display", label: t("螢幕"), note: displayNote) { onOpen(.display) }
        Tile(symbol: "slider.horizontal.3", label: t("畫質"), note: state.quality.name) { onOpen(.quality) }
        if state.can(.record) {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                recordTile(now: context.date.timeIntervalSince1970 * 1000)
            }
        }
        if state.can(.privacy) {
            Tile(symbol: "rectangle.fill", label: t("黑屏"), note: state.privacy ? t("開") : t("關"), allowed: may.privacy, isOn: state.privacy) {
                onOpen(.privacy)
            }
        }
    }

    private var displayNote: String {
        let index = state.displays.firstIndex { $0.id == state.activeDisplayId } ?? 0
        return state.displays.count > 1 ? "\(index + 1)/\(state.displays.count)" : ""
    }

    private func recordTile(now: Double) -> some View {
        let since = state.recordingSince
        return Tile(
            symbol: since == nil ? "record.circle" : "stop.circle",
            label: since == nil ? t("錄影") : t("停止錄影"),
            note: since.map { elapsed(now - $0) } ?? "",
            allowed: may.record,
            isOn: since != nil
        ) {
            if since == nil {
                model.session.startRecording()
            } else {
                model.session.stopRecording()
            }
            actions.close()
        }
        .accessibilityIdentifier("tile-record")
    }

    @ViewBuilder
    private var connection: some View {
        Tile(symbol: "info.circle", label: t("連線資訊"), note: connectionNote) { onOpen(.stats) }
        if state.can(.tunnel) {
            let active = model.tunnel.rules.filter(\.on).count
            Tile(symbol: "arrow.left.arrow.right", label: t("通道"), note: active > 0 ? t("{n} 個", ["n": active]) : "", allowed: may.tunnel) { onOpen(.tunnel) }
        }
        if !isPhone {
            Tile(symbol: "hand.draw", label: t("手勢"), action: actions.openHelp)
        }
        DisconnectTile { model.session.disconnect() }
    }

    private var connectionNote: String {
        if state.people.count > 1 { return t("{n} 人", ["n": state.people.count]) }
        return state.rttMs.map { "\(max(1, Int($0.rounded()))) ms" } ?? ""
    }
}

/// Asks once more, for three seconds.
private struct DisconnectTile: View {
    let action: () -> Void
    @State private var asking = false
    @State private var asked = 0

    var body: some View {
        Tile(symbol: "xmark.circle", label: asking ? t("確定中斷？") : t("中斷連線"), danger: true) {
            if asking {
                action()
            } else {
                asking = true
                asked += 1
            }
        }
        .accessibilityIdentifier("disconnect")
        .task(id: asked) {
            guard asking else { return }
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if !Task.isCancelled { asking = false }
        }
    }
}

extension SessionState {
    /// Why drawing is not possible now, or nil.
    var drawingBlocked: String? {
        if !permissions.draw { return t("沒有這項權限（PD-702）") }
        return desk.place == .user ? nil : t("這個畫面不能畫白板")
    }
}

/// 0:07, 12:30, 1:02:03
func elapsed(_ ms: Double) -> String {
    let seconds = max(0, Int(ms / 1000))
    let rest = String(format: "%02d", seconds % 60)
    guard seconds >= 3600 else { return "\(seconds / 60):" + rest }
    return "\(seconds / 3600):" + String(format: "%02d:", seconds / 60 % 60) + rest
}
