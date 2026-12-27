import CoreImage.CIFilterBuiltins
import JRYDeskCore
import SwiftUI

/// The list of computers on all devices of the user.
struct BookPage: View {
    @ObservedObject var model: AppModel
    @State private var text = ""
    @State private var scanning = false
    @State private var showsKey = false
    @State private var erasing = false
    /// A scanned code that the user has not agreed to yet.
    @State private var joining: String?
    @Environment(\.dismiss) private var dismiss

    init(model: AppModel, joining: String? = nil) {
        self.model = model
        _joining = State(initialValue: joining)
    }

    private var book: BookState { model.book }

    var body: some View {
        FormPage(title: t("用同步碼同步"), onDone: { dismiss() }) {
            if let error = book.error {
                FormError(text: error.text)
                    .accessibilityIdentifier("book-error")
            }
            if let joining {
                question(joining)
            } else if let key = book.key {
                on(key)
            } else {
                off
            }
        }
        .overlay(alignment: .top) {
            ToastStack(toasts: model.state.toasts, moving: [], model: model)
                .padding(10)
        }
        .fullScreenCover(isPresented: $scanning) {
            ScannerScreen(syncOnly: true) { code in
                scanning = false
                if case let .sync(link) = code { joining = link }
            }
        }
        .confirmationDialog(t("要刪除同步資料嗎？"), isPresented: $erasing, titleVisibility: .visible) {
            Button(t("刪除"), role: .destructive) { model.bookSync.erase() }
            Button(t("取消"), role: .cancel) {}
        } message: {
            Text(t("所有裝置都會停止同步。"))
        }
    }

    // MARK: Joining

    /// The code names the server, and whoever made it can read what is put there.
    private func question(_ code: String) -> some View {
        var notes = [t("持有同步碼的人都能查看和修改清單，請只加入自己的裝置。")]
        if book.key != nil { notes.append(t("目前的同步會停止。")) }
        if let server = SyncKey.parseLink(code)?.server, server != model.server {
            notes.append(t("伺服器：{name}", ["name": server.shortText]))
        }
        return FormSection(t("加入這份清單？"), footer: notes.joined(separator: "\n")) {
            FormRow(t("加入")) {
                model.bookSync.join(code)
                joining = nil
            }
            .accessibilityIdentifier("book-join")
            FormRow(t("不要加入")) { joining = nil }
        }
    }

    // MARK: Off

    @ViewBuilder
    private var off: some View {
        FormSection(footer: t("清單會加密同步，不含密碼。")) {
            FormRow(book.busy ? t("處理中…") : t("開始同步")) { model.bookSync.create() }
                .disabled(book.busy)
                .accessibilityIdentifier("book-create")
        }
        FormSection(t("加入其他裝置")) {
            FormRow(t("掃描同步碼"), "qrcode.viewfinder") { scanning = true }
                .disabled(book.busy)
            TextField(t("輸入或貼上同步碼"), text: $text)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .keyboardType(.asciiCapable)
                .submitLabel(.join)
                .onSubmit(join)
                .accessibilityLabel(t("同步碼"))
                .accessibilityIdentifier("book-key")
            FormRow(t("加入"), action: join)
                .disabled(book.busy || blank)
        }
    }

    private var blank: Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func join() {
        if !blank { model.bookSync.join(text) }
    }

    // MARK: On

    @ViewBuilder
    private func on(_ key: String) -> some View {
        FormSection {
            InfoRow(t("上次同步"), status)
            FormRow(t("立即同步"), "arrow.triangle.2.circlepath") { model.bookSync.sync() }
                .disabled(book.busy)
        }
        FormSection(footer: t("在其他裝置掃描或輸入同步碼。")) {
            if showsKey {
                VStack(spacing: 12) {
                    if let code = book.link.flatMap(Self.code) {
                        Image(uiImage: code)
                            .interpolation(.none)
                            .resizable()
                            .scaledToFit()
                            .padding(14)
                            // Always dark on light: many readers do not know the other way round.
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .frame(maxWidth: 220)
                            .accessibilityLabel(t("同步碼的 QR code"))
                    }
                    Text(key)
                        .font(.callout.weight(.semibold).monospaced())
                        .multilineTextAlignment(.center)
                        .textSelection(.enabled)
                        .privacySensitive()
                        .accessibilityIdentifier("sync-key")
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                FormRow(t("複製同步碼"), "doc.on.doc") { model.copySyncKey(key) }
            } else {
                FormRow(t("顯示同步碼"), "qrcode") { showsKey = true }
                    .accessibilityIdentifier("show-key")
            }
        }
        #if DEBUG
        .onAppear { showsKey = model.demo == .syncOn }
        #endif
        FormSection {
            FormRow(t("停止同步")) {
                model.bookSync.stop()
                showsKey = false
            }
            FormRow(t("刪除同步資料"), danger: true) { erasing = true }
                .disabled(book.busy)
        }
    }

    private var status: String {
        if book.busy { return t("正在同步…") }
        guard book.at > 0 else { return t("尚未同步") }
        return formatDay(book.at) + " " + formatTime(book.at)
    }

    private static func code(_ link: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(link.utf8)
        filter.correctionLevel = "M"
        guard let image = filter.outputImage, let made = CIContext().createCGImage(image, from: image.extent) else { return nil }
        return UIImage(cgImage: made)
    }
}
