import JRYDeskCore
import SwiftUI
import UIKit

struct FilesPage: View {
    @ObservedObject var model: AppModel
    @State private var filter = ""

    private var files: FilesState { model.files }
    private var folder: String { files.listing?.path ?? "" }
    private var transfers: [Transfer] { files.transfers.filter { $0.purpose == .files } }
    /// Both sides also exchange whole folders.
    private var folders: Bool { model.state.can(.tree) }

    private var entries: [FileEntry] {
        let all = files.listing?.entries ?? []
        let wanted = filter.trimmingCharacters(in: .whitespaces)
        return wanted.isEmpty ? all : all.filter { $0.name.localizedCaseInsensitiveContains(wanted) }
    }

    var body: some View {
        List {
            if !transfers.isEmpty {
                Section {
                    ForEach(transfers) { transfer in
                        TransferRow(transfer: transfer, model: model)
                    }
                } header: {
                    Text(t("傳輸")).foregroundColor(.pdMuted)
                }
                .listRowBackground(Color.pdRaise)
            }
            Section {
                pathRow
                if (files.listing?.entries.count ?? 0) > 20 {
                    TextField(t("搜尋這個資料夾"), text: $filter)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .frame(minHeight: 44)
                }
                if let error = files.listError {
                    errorRow(error)
                }
            } footer: {
                if let note {
                    Text(note).foregroundColor(.pdMuted)
                }
            }
            .listRowBackground(Color.pdSurface)
            Section {
                content
            }
            .listRowBackground(Color.pdSurface)
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            if files.listing == nil {
                model.session.transfers.list("")
            }
        }
    }

    private var note: String? {
        guard let listing = files.listing else { return nil }
        if listing.path.isEmpty { return t("現在上傳會放到電腦的「下載\\JRYDesk」。") }
        if listing.truncated { return t("項目太多，只顯示前 {n} 個。", ["n": listing.entries.count]) }
        return nil
    }

    private var pathRow: some View {
        HStack(spacing: 4) {
            if let parent = files.listing?.parent {
                IconButton(symbol: "arrow.up", label: t("上一層"), tint: .pdAccent) { go(parent) }
            }
            Text(folder.isEmpty ? t("這台電腦") : folder)
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity, alignment: .leading)
            Menu {
                Button {
                    model.screens.pickPhotos(upload)
                } label: {
                    Label(t("照片圖庫"), systemImage: "photo.on.rectangle")
                }
                Button {
                    model.screens.pickDocuments(upload)
                } label: {
                    Label(t("選擇檔案"), systemImage: "doc")
                }
                if folders {
                    Button {
                        model.screens.pickFolder(upload)
                    } label: {
                        Label(t("選擇資料夾"), systemImage: "folder")
                    }
                }
            } label: {
                Label(t("上傳"), systemImage: "square.and.arrow.up")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(.pdOnAccent)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .paper(.pdAccent, radius: 12, lift: 0.5)
            }
            .accessibilityLabel(t("上傳"))
        }
    }

    /// To the folder that is open when the choice is made.
    private func upload(_ items: [UploadItem]) {
        model.session.transfers.upload(items, to: model.files.listing?.path ?? "")
    }

    private func errorRow(_ error: TransferError) -> some View {
        HStack {
            Text(Failures.text(error))
                .foregroundColor(.pdDanger)
            Spacer()
            Button(t("重新載入")) { go(folder) }
                .buttonStyle(.borderless)
                .frame(minHeight: 44)
        }
    }

    @ViewBuilder
    private var content: some View {
        ForEach(entries) { entry in
            HStack(spacing: 0) {
                Button {
                    open(entry)
                } label: {
                    EntryRow(entry: entry)
                }
                .buttonStyle(.plain)
                if folders, entry.kind == .dir, !folder.isEmpty {
                    IconButton(symbol: "arrow.down.circle", label: t("下載資料夾 {name}", ["name": entry.name]), tint: .pdAccent) {
                        model.session.transfers.download(entry)
                    }
                }
            }
            .disabled(files.loading)
        }
        if files.loading && files.listing == nil {
            BusyLine(text: t("讀取中…"))
                .frame(maxWidth: .infinity)
        } else if files.listing != nil && entries.isEmpty {
            Text(filter.isEmpty ? t("這個資料夾是空的") : t("沒有符合的項目"))
                .foregroundColor(.pdMuted)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    private func open(_ entry: FileEntry) {
        if entry.kind == .file {
            model.session.transfers.download(entry)
        } else {
            go(entry.path)
        }
    }

    private func go(_ path: String) {
        filter = ""
        model.session.transfers.list(path)
    }
}

private struct EntryRow: View {
    let entry: FileEntry

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.title3)
                .foregroundColor(.pdAccent)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.name)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if entry.kind == .file {
                    Text(details)
                        .font(.caption)
                        .foregroundColor(.pdMuted)
                }
            }
            Spacer(minLength: 0)
            Image(systemName: entry.kind == .file ? "arrow.down.circle" : "chevron.right")
                .font(entry.kind == .file ? .body : .footnote.weight(.semibold))
                .foregroundColor(entry.kind == .file ? .pdAccent : .pdMuted)
                .accessibilityHidden(true)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(entry.kind == .file ? t("下載") : t("開啟"))
    }

    private var symbol: String {
        switch entry.kind {
        case .file: return "doc"
        case .dir: return "folder"
        case .drive: return "internaldrive"
        }
    }

    private var details: String {
        let size = formatBytes(entry.size)
        return entry.modified > 0 ? size + " · " + formatDay(entry.modified) : size
    }
}

private struct TransferRow: View {
    let transfer: Transfer
    let model: AppModel
    @State private var anchor = AnchorBox()

    private var files: TransferCenter { model.session.transfers }
    private var failed: Bool { transfer.state == .failed }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                Image(systemName: transfer.kind == .download ? "arrow.down" : "arrow.up")
                    .foregroundColor(failed ? .pdDanger : .pdAccent)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(transfer.name)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(status)
                        .font(.caption.monospacedDigit())
                        .foregroundColor(failed ? .pdDanger : .pdMuted)
                    if transfer.running {
                        ProgressView(value: transfer.progress)
                            .accessibilityLabel(transfer.name)
                    }
                }
                Spacer(minLength: 0)
                IconButton(symbol: "xmark", label: transfer.running ? t("取消 {name}", ["name": transfer.name]) : t("移除 {name}", ["name": transfer.name])) {
                    if transfer.running {
                        files.cancel(transfer.id)
                    } else {
                        files.dismiss(transfer.id)
                    }
                }
            }
            HStack(spacing: 10) {
                if transfer.canRetry {
                    action(transfer.done > 0 ? t("繼續") : t("重試")) { files.retry(transfer.id) }
                }
                if transfer.state == .finished, !transfer.files.isEmpty {
                    action(t("儲存")) { model.screens.export(transfer.files) }
                    action(t("分享")) { model.screens.share(transfer.files, from: anchor.view) }
                        .background(AnchorView(box: anchor))
                }
            }
        }
        .frame(minHeight: 48)
    }

    private func action(_ title: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundColor(.pdOnAccent)
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
                .paper(.pdAccent, radius: 12, lift: 0.5)
        }
        .buttonStyle(.plain)
    }

    private var status: String {
        let amount = formatBytes(transfer.done) + " / " + formatBytes(transfer.size)
        switch transfer.state {
        case .queued:
            return t("等候中")
        case .waiting:
            return t("等待重新連線，已完成 {size}", ["size": formatBytes(transfer.done)])
        case .active:
            guard let folder = transfer.folder else { return amount }
            return folder.total == 0 && transfer.size == 0 ? t("正在讀取資料夾…") : t("{done} / {total} 個檔案，{size}", ["done": folder.done, "total": folder.total, "size": amount])
        case .failed:
            return Failures.text(transfer.error ?? .io)
        case .finished:
            let skipped = transfer.folder?.skipped ?? 0
            return (transfer.kind == .upload ? t("已傳到電腦") : formatBytes(transfer.size)) + (skipped > 0 ? " · " + t("略過 {n} 個", ["n": skipped]) : "")
        }
    }
}

/// Remembers the UIKit view behind a SwiftUI button, for the popover of the share sheet.
private final class AnchorBox {
    weak var view: UIView?
}

private struct AnchorView: UIViewRepresentable {
    let box: AnchorBox

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        box.view = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        box.view = view
    }
}
