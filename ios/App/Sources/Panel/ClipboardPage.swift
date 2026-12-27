import JRYDeskCore
import SwiftUI
import UniformTypeIdentifiers

struct ClipboardPage: View {
    @ObservedObject var model: AppModel
    @State private var text = ""

    /// Both sides also exchange pictures and files.
    private var rich: Bool { model.state.can(.clip) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                SheetTitle(t("傳送到電腦"))
                Spacer()
                // The system button reads the pasteboard on a tap, without a permission question.
                PasteButton(supportedContentTypes: rich ? [.item] : [.text, .url]) { providers in
                    Task { @MainActor in await paste(providers) }
                }
                .labelStyle(.titleAndIcon)
                .buttonBorderShape(.capsule)
            }
            TextField(t("在這裡貼上或輸入文字"), text: $text, axis: .vertical)
                .lineLimit(3...6)
                .fieldBox()
                .accessibilityLabel(t("傳送到電腦的文字"))
            HStack(spacing: 12) {
                Button(t("傳送文字"), action: send)
                    .buttonStyle(PaperButtonStyle(kind: .go))
                    .disabled(text.isEmpty)
                if rich { choose }
            }
            SheetTitle(t("電腦的剪貼簿"))
                .padding(.top, 8)
            if let offered = model.state.clip.offer {
                OfferCard(model: model, offered: offered)
            } else if let received = model.state.clipboard {
                receivedText(received.text)
            } else {
                Text(t("電腦上複製的內容會出現在這裡"))
                    .font(.callout)
                    .foregroundColor(.pdMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var choose: some View {
        Menu {
            Button {
                model.screens.pickPhotos { model.sendToClipboard($0, picture: true) }
            } label: {
                Label(t("照片圖庫"), systemImage: "photo.on.rectangle")
            }
            Button {
                model.screens.pickDocuments { model.sendToClipboard($0, picture: false) }
            } label: {
                Label(t("選擇檔案"), systemImage: "folder")
            }
        } label: {
            Label(t("圖片或檔案"), systemImage: "paperclip")
                .font(.body.weight(.bold))
                .foregroundColor(.pdInk)
                .frame(maxWidth: .infinity, minHeight: 50)
                .paper(radius: 13, lift: 0.6)
        }
        .accessibilityIdentifier("clip-files")
    }

    @ViewBuilder
    private func receivedText(_ received: String) -> some View {
        ScrollView {
            Text(received)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(14)
        }
        .frame(maxHeight: 160)
        .fixedSize(horizontal: false, vertical: true)
        .paper(radius: 14, lift: 0.6)
        Button(t("複製到手機")) { model.copyToPhone(received) }
            .buttonStyle(PaperButtonStyle(kind: .plain))
    }

    /// Text goes into the field, where it can still be changed. Pictures and files go straight to the computer.
    private func paste(_ providers: [NSItemProvider]) async {
        let words = providers.filter(ItemCopy.isText)
        if !rich || words.count == providers.count {
            var lines: [String] = []
            for provider in words {
                if let line = await ItemCopy.text(provider) { lines.append(line) }
            }
            if !lines.isEmpty { text = lines.joined(separator: "\n") }
            return
        }
        let others = providers.filter { !ItemCopy.isText($0) }
        let picture = others.allSatisfy(ItemCopy.isPicture)
        model.sendToClipboard(await model.screens.copies(of: others), picture: picture)
    }

    private func send() {
        if model.session.sendClipboard(text) {
            model.session.toast(t("已放到電腦的剪貼簿"))
            text = ""
        } else {
            model.session.toast(t("傳送失敗，請再試一次"))
        }
    }
}

/// What the computer has copied, and what can be done with it.
private struct OfferCard: View {
    let model: AppModel
    let offered: ClipState.Offered

    private var offer: Offer { offered.offer }
    private var isPicture: Bool { offer.kind == .image }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                if isPicture, let file = offered.files.first {
                    Thumbnail(file: file)
                } else {
                    Image(systemName: symbol)
                        .font(.title2)
                        .foregroundColor(.pdAccent)
                        .frame(width: 32)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(isPicture ? t("圖片") : offer.name)
                        .font(.body.weight(.semibold))
                        .lineLimit(2)
                    Text(status)
                        .font(.footnote)
                        .foregroundColor(.pdMuted)
                }
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
            Flow(spacing: 10) {
                switch offered.step {
                case .there: action(t("取回")) { model.session.clip.fetch() }
                case .failed: action(t("重試")) { model.session.clip.fetch() }
                case .coming: EmptyView()
                case .ready:
                    if isPicture, let file = offered.files.first {
                        action(t("複製到手機")) {
                            model.copyPicture(file)
                            model.session.toast(t("已複製到手機"))
                        }
                    }
                    action(t("儲存")) { model.screens.export(offered.files) }
                    action(t("分享")) { model.screens.share(offered.files) }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .paper(radius: 14, lift: 0.6)
        .accessibilityIdentifier("offer")
    }

    private var symbol: String {
        if isPicture { return "photo" }
        return offer.items.first?.dir == true ? "folder" : "doc"
    }

    private var status: String {
        switch offered.step {
        case .coming: return t("正在取回…")
        case .failed: return t("無法取回")
        case .there, .ready: return formatBytes(offer.size)
        }
    }

    private func action(_ title: String, _ run: @escaping () -> Void) -> some View {
        Button(title, action: run)
            .buttonStyle(PaperButtonStyle(kind: .plain, wide: false))
    }
}

private struct Thumbnail: View {
    let file: URL
    @State private var picture: UIImage?

    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture)
                    .resizable()
                    .scaledToFit()
            } else {
                Color.pdRaise
            }
        }
        .frame(maxWidth: 130, maxHeight: 90)
        .accessibilityLabel(t("電腦複製的圖片"))
        .task(id: file) { picture = await ItemCopy.thumbnail(file) }
    }
}
