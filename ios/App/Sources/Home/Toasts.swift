import JRYDeskCore
import SwiftUI
import UIKit

extension FilesState {
    /// Between the clipboards, or from the printer. Files have a page of their own.
    var moving: [Transfer] {
        transfers.filter { $0.purpose != .files && ($0.state == .active || $0.state == .waiting) }
    }
}

/// What has happened, above everything else.
struct ToastStack: View {
    /// The others move up as these are closed.
    private static let most = 4
    let toasts: [Toast]
    let moving: [Transfer]
    let model: AppModel

    var body: some View {
        VStack(spacing: 6) {
            ForEach(moving) { transfer in
                MovingRow(transfer: transfer, model: model)
            }
            ForEach(toasts.suffix(Self.most)) { toast in
                ToastRow(toast: toast, model: model)
            }
        }
        .frame(maxWidth: 480)
        .foregroundColor(Color(uiColor: Palette.stageInk))
        .dynamicTypeSize(Skin.shared.typeSize)
    }
}

private struct ToastRow: View {
    let toast: Toast
    let model: AppModel

    private var actions: [ToastAction] {
        guard let copy = toast.copy else { return toast.actions }
        return [ToastAction(t("複製")) { [model] in model.copyToPhone(copy) }] + toast.actions
    }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Text(toast.text)
                    .font(.subheadline)
                    .lineLimit(5)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 8)
                    .frame(minHeight: 48)
                if !actions.isEmpty {
                    Flow(spacing: 18, lineSpacing: 0) {
                        ForEach(actions.indices, id: \.self) { index in
                            button(actions[index])
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 16)
            IconButton(symbol: "xmark", label: t("關閉通知"), tint: Color(uiColor: Palette.stageMuted)) {
                model.session.dismissToast(toast.id)
            }
            .padding(.top, 2)
        }
        .paper(Color(uiColor: Palette.stageSurface), radius: 14, lift: 1)
        .accessibilityElement(children: .contain)
        .onAppear {
            UIAccessibility.post(notification: .announcement, argument: toast.text)
        }
    }

    private func button(_ action: ToastAction) -> some View {
        Button(action.label) {
            // What waits for the user stays: opening it is no reason not to save it as well.
            if !toast.stay { model.session.dismissToast(toast.id) }
            action.run()
        }
        .font(.subheadline.weight(.bold))
        .foregroundColor(Color(uiColor: Palette.stageAccent))
        .frame(minWidth: 44, minHeight: 44)
    }
}

private struct MovingRow: View {
    let transfer: Transfer
    let model: AppModel

    private var title: String {
        if transfer.kind == .upload { return t("正在傳到剪貼簿：{name}", ["name": transfer.name]) }
        return t("正在取回{what}：{name}", ["what": transfer.purpose == .print ? t("列印文件") : t("剪貼簿"), "name": transfer.name])
    }

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.subheadline)
                    .lineLimit(2)
                Text(transfer.state == .waiting ? t("等待重新連線") : formatBytes(transfer.done) + " / " + formatBytes(transfer.size))
                    .font(.caption.monospacedDigit())
                    .foregroundColor(Color(uiColor: Palette.stageMuted))
                ProgressView(value: transfer.progress)
                    .tint(Color(uiColor: Palette.stageAccent))
                    .accessibilityLabel(transfer.name)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(t("取消")) {
                if model.state.clip.sending?.transfer == transfer.id {
                    model.session.clip.cancel()
                } else {
                    model.session.transfers.cancel(transfer.id)
                }
            }
            .font(.subheadline.weight(.bold))
            .foregroundColor(Color(uiColor: Palette.stageAccent))
            .frame(minWidth: 44, minHeight: 44)
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .paper(Color(uiColor: Palette.stageSurface), radius: 14, lift: 1)
    }
}

extension Transfer {
    var progress: Double {
        size > 0 ? min(1, max(0, Double(done) / Double(size))) : 0
    }
}
