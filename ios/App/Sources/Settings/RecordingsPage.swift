import JRYDeskCore
import SwiftUI

/// What was recorded on this device.
struct RecordingsPage: View {
    @ObservedObject var model: AppModel
    @ObservedObject var recordings: Recordings
    @State private var removing: SavedVideo?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        FormPage(title: t("錄影"), onDone: { dismiss() }) {
            FormSection {
                if recordings.videos.isEmpty {
                    Text(t("還沒有錄影"))
                        .foregroundColor(.pdMuted)
                }
                ForEach(recordings.videos) { video in
                    row(video)
                }
            }
        }
        .overlay(alignment: .top) {
            ToastStack(toasts: model.state.toasts, moving: [], model: model)
                .padding(10)
        }
        // The Files app may have changed something meanwhile.
        .onAppear {
            #if DEBUG
            if model.demo != nil { return }
            #endif
            recordings.refresh()
        }
        .confirmationDialog(
            t("要刪除這段錄影嗎？"),
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible,
            presenting: removing
        ) { video in
            Button(t("刪除"), role: .destructive) { recordings.remove(video) }
            Button(t("取消"), role: .cancel) {}
        } message: { video in
            Text(video.name)
        }
    }

    private func row(_ video: SavedVideo) -> some View {
        HStack(spacing: 4) {
            Button {
                model.screens.play(video.url)
            } label: {
                HStack(spacing: 14) {
                    Image(systemName: "play.fill")
                        .foregroundColor(.pdAccent)
                        .frame(width: 26)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(video.name)
                            .multilineTextAlignment(.leading)
                        Text(formatBytes(video.size))
                            .font(.footnote.monospacedDigit())
                            .foregroundColor(.pdMuted)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint(t("播放"))
            Menu {
                Button { model.screens.share([video.url]) } label: { Label(t("分享"), systemImage: "square.and.arrow.up") }
                Button { model.screens.saveToPhotos(video.url) } label: { Label(t("存到照片"), systemImage: "photo.on.rectangle") }
                Button(role: .destructive) { removing = video } label: { Label(t("刪除"), systemImage: "trash") }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.semibold))
                    .foregroundColor(.pdMuted)
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel(t("{name} 的選項", ["name": video.name]))
        }
    }
}
