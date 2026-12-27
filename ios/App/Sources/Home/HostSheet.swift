import JRYDeskCore
import SwiftUI

/// Rename, favourite, wake, forget, delete.
struct HostSheet: View {
    @ObservedObject var model: AppModel
    let host: KnownHost
    @State private var alias: String
    @State private var confirming = false
    @AppStorage(AppInfo.developerKey) private var developer = false
    @Environment(\.dismiss) private var dismiss

    init(model: AppModel, host: KnownHost) {
        self.model = model
        self.host = host
        _alias = State(initialValue: host.alias ?? "")
    }

    private var isFavourite: Bool {
        model.hosts.first(where: { $0.id == host.id })?.favorite ?? host.favorite
    }

    var body: some View {
        FormPage(title: host.displayName, done: t("儲存"), onDone: save) {
            Section {
                CoverView(image: model.cover(host.id))
                    .frame(maxWidth: 280)
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
            }
            FormSection(t("名稱")) {
                TextField(host.name, text: $alias)
                    .submitLabel(.done)
                    .onSubmit(save)
                    .accessibilityLabel(t("名稱"))
            }
            FormSection {
                if model.wakeable(host.id) != nil {
                    FormRow(t("喚醒並連線"), "power") {
                        dismiss()
                        model.wake(host.id)
                    }
                }
                FormRow(isFavourite ? t("從最愛移除") : t("加入最愛"), isFavourite ? "star.slash" : "star") {
                    model.store.setFavorite(host.id, !isFavourite)
                }
                if model.store.remembers(host.id) {
                    FormRow(t("忘記登入"), "key") {
                        model.store.forgetLogin(host.id)
                        dismiss()
                    }
                }
            }
            FormSection {
                InfoRow("ID", HostID.format(host.id))
                if developer, let server = host.server {
                    InfoRow(t("伺服器"), server.shortText)
                }
            }
            FormSection {
                FormRow(t("從清單刪除"), danger: true) { confirming = true }
            }
        }
        .confirmationDialog(t("要刪除「{name}」嗎？", ["name": host.displayName]), isPresented: $confirming, titleVisibility: .visible) {
            Button(t("刪除"), role: .destructive) {
                model.store.removeHost(host.id)
                dismiss()
            }
            Button(t("取消"), role: .cancel) {}
        }
        .presentationDetents([.medium, .large])
    }

    private func save() {
        let name = alias.trimmingCharacters(in: .whitespacesAndNewlines)
        model.store.setAlias(host.id, name.isEmpty ? nil : String(name.prefix(40)))
        dismiss()
    }
}
