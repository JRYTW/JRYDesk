import JRYDeskCore
import SwiftUI
import UIKit

/// The sun has set over the computer, until it is back.
struct ReconnectView: View {
    var cover: UIImage
    /// Somebody signed in to Windows, and the picture moves to their desktop.
    var handoff: Bool
    let onRetry: () -> Void
    let onStop: () -> Void

    var body: some View {
        ZStack {
            Color(uiColor: Palette.stage).opacity(0.85).ignoresSafeArea()
            VStack(spacing: 10) {
                CoverView(image: cover)
                    .overlay(Color(uiColor: Palette.stage).opacity(0.68))
                    .overlay {
                        ProgressView()
                            .controlSize(.large)
                            .tint(Color(uiColor: Palette.stageSun))
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .frame(maxHeight: 104)
                Text(handoff ? t("正在切換到你的桌面") : t("正在重新連線"))
                    .font(.title3.weight(.bold))
                    .padding(.top, 8)
                    .accessibilityAddTraits(.isHeader)
                HStack(spacing: 12) {
                    Button(t("立即重試"), action: onRetry)
                        .buttonStyle(PaperButtonStyle(kind: .main))
                    Button(t("結束連線"), action: onStop)
                        .buttonStyle(PaperButtonStyle(kind: .plain))
                }
                .frame(maxWidth: 360)
                .padding(.top, 12)
            }
            .multilineTextAlignment(.center)
            .padding(24)
        }
        .foregroundColor(Color(uiColor: Palette.stageInk))
        // The buttons in their dark variant, as everything on this screen.
        .environment(\.colorScheme, .dark)
        .dynamicTypeSize(Skin.shared.typeSize)
    }
}

/// What is going on at this moment.
struct StageStatus: Equatable {
    var chips: [Chip] = []
    var recordingSince: Double?
    /// Lock screen, sign-in and permission prompts.
    var place = DeskPlace.user
    var service = false
    var sas = false

    struct Chip: Equatable, Identifiable {
        var text: String

        var id: String { text }
    }

    init(_ state: SessionState) {
        recordingSince = state.recordingSince

        if state.unstable, state.phase == .connected { chips.append(Chip(text: t("網路不穩"))) }
        if !state.permissions.input { chips.append(Chip(text: t("僅供觀看"))) }
        if state.privacy { chips.append(Chip(text: t("電腦已黑屏"))) }
        let others = state.people.filter { $0.id != state.you }
        if !others.isEmpty {
            chips.append(Chip(text: t("{n} 人連線", ["n": others.count + 1])))
            if others.contains(where: { $0.recording }) { chips.append(Chip(text: t("有人在錄影"))) }
        }
        if state.phase == .connected {
            place = state.desk.place
            service = state.desk.service
            sas = service && place != .user && place != .secure && state.can(.sas, \.input)
        }
    }

    var isEmpty: Bool { chips.isEmpty && recordingSince == nil && place == .user }
    /// Otherwise fingers go through to the picture.
    var hasButtons: Bool { recordingSince != nil || sas }
}

/// In the corner of the picture.
/// What the line does at this moment.
struct LinkNow: Equatable {
    var texts: [String]
    var isPoor: Bool

    init(_ s: LinkStats, rttMs: Double?) {
        let rtt = s.rttMs ?? rttMs
        texts = [
            rtt.map { "\(max(1, Int($0.rounded()))) ms" } ?? "– ms",
            s.fps.map { "\(Int($0.rounded())) fps" } ?? "– fps",
            s.kbps.map { $0 >= 1000 ? String(format: "%.1f Mbps", $0 / 1000) : "\(Int($0.rounded())) kbps" } ?? "–",
        ]
        if let relayed = s.relayed { texts.append(relayed ? t("中繼") : s.lan == true ? t("內網") : t("直連")) }
        isPoor = (rtt ?? 0) > 220
    }
}

struct StatusCorner: View {
    var status: StageStatus
    var link: LinkNow?
    let onStopRecording: () -> Void
    let onSas: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Flow(spacing: 6) {
                if let link {
                    HStack(spacing: 9) {
                        ForEach(Array(link.texts.enumerated()), id: \.offset) { i, text in
                            Text(text).foregroundColor(Color(uiColor: i == 0 && link.isPoor ? Palette.stageSun : Palette.stageInk))
                        }
                    }
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(Color(uiColor: Palette.stageSurface)))
                    .accessibilityHidden(true)
                }
                if let since = status.recordingSince {
                    RecordingChip(since: since, action: onStopRecording)
                }
                ForEach(status.chips) { chip in
                    Text(chip.text)
                        .font(.caption.weight(.semibold))
                        .foregroundColor(Color(uiColor: Palette.stageInk))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Capsule().fill(Color(uiColor: Palette.stageSurface)))
                }
            }
            if status.place != .user { hint }
        }
        .environment(\.colorScheme, .dark)
        // It lies on the picture, where very large type would cover what it is about.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .dynamicTypeSize(Skin.shared.typeSize)
    }

    private var hint: some View {
        HStack(spacing: 12) {
            Image(systemName: "lock.shield.fill")
                .font(.title3)
                .foregroundColor(Color(uiColor: Palette.stageSun))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.bold))
                Text(advice)
                    .font(.footnote)
                    .foregroundColor(Color(uiColor: Palette.stageMuted))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if status.sas {
                Button("Ctrl+Alt+Del", action: onSas)
                    .font(.footnote.weight(.bold))
                    .foregroundColor(Color(uiColor: Palette.stageAccent))
                    .frame(minHeight: 44)
                    .fixedSize()
                    .accessibilityIdentifier("hint-sas")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(maxWidth: 460, alignment: .leading)
        .foregroundColor(Color(uiColor: Palette.stageInk))
        .paper(Color(uiColor: Palette.stageSurface), radius: 12, lift: 0.8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("desk-hint")
    }

    private var title: String {
        switch status.place {
        case .lock: return t("電腦已鎖定")
        case .login: return t("還沒有人登入 Windows")
        case .secure, .user: return t("Windows 正在顯示安全畫面")
        }
    }

    private var advice: String {
        if !status.service { return t("電腦未啟用「控制鎖定與登入畫面」（PD-714）") }
        if status.place == .secure { return t("可以從這裡操作") }
        return status.sas ? t("需要時按 Ctrl+Alt+Del") : t("可以從這裡登入")
    }
}

private struct RecordingChip: View {
    let since: Double
    let action: () -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let time = elapsed(context.date.timeIntervalSince1970 * 1000 - since)
            Button(action: action) {
                HStack(spacing: 8) {
                    Circle().fill(Color.white).frame(width: 9, height: 9)
                    // Room for the hours, because nobody measures it again when they come.
                    Text(time).frame(minWidth: 52, alignment: .leading)
                    Text(t("停止"))
                }
                .font(.footnote.weight(.bold).monospacedDigit())
                .foregroundColor(.white)
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Capsule().fill(Palette.rgb(0xB3301F).color))
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(t("正在錄影，{time}。按一下停止", ["time": time]))
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("chip-record")
        }
    }
}
