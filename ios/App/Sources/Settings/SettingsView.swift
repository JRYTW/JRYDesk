import JRYDeskCore
import SwiftUI
import UIKit

struct SettingsView: View {
    enum Page { case all, update }

    private enum Sheet: String, Identifiable {
        case account, look, book, recordings

        var id: String { rawValue }
    }

    @ObservedObject var model: AppModel
    @State private var address: String
    @State private var error = ""
    @State private var practising = false
    @State private var sheet: Sheet?
    @State private var taps = 0
    @State private var lastTap: Date?
    @AppStorage(AppInfo.developerKey) private var developer = false
    @Environment(\.dismiss) private var dismiss
    private let page: Page

    init(model: AppModel, page: Page = .all) {
        self.model = model
        self.page = page
        _address = State(initialValue: model.server?.origin ?? "")
    }

    var body: some View {
        FormPage(title: page == .update ? t("更新") : t("設定"), onDone: { if saveServer() { dismiss() } }) {
            if page == .all {
                if model.account.info != nil { accountPart }
                input
                device
            }
            if model.update != .off {
                UpdatePart(model: model)
            }
            if page == .all {
                about
                if developer { advanced }
            }
        }
        // New colours and words reach the rows that nothing else has changed; what is above stays open.
        .id(model.prefs.look)
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .account: AccountPage(model: model)
            case .look: AppearancePage(model: model)
            case .book: BookPage(model: model)
            case .recordings: RecordingsPage(model: model, recordings: model.recordings)
            }
        }
        #if DEBUG
        .onAppear {
            switch model.demo {
            case .recordings: sheet = .recordings
            case .account, .signedOut: sheet = .account
            case .look: sheet = .look
            default: break
            }
        }
        #endif
        .fullScreenCover(isPresented: $practising) {
            TutorialScreen(mode: model.prefs.mode, speed: model.prefs.speed) { practising = false }
                .ignoresSafeArea()
        }
    }

    // MARK: Account

    private var accountPart: some View {
        FormSection {
            Button {
                sheet = .account
            } label: {
                HStack {
                    AccountLine(account: model.account)
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundColor(.pdMuted)
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .foregroundColor(.pdInk)
            .accessibilityElement(children: .combine)
            .accessibilityHint(t("帳戶"))
            .accessibilityIdentifier("open-account")
        }
    }

    // MARK: Input

    private var input: some View {
        let mode = Binding<PointerMode>(
            get: { model.prefs.mode },
            set: { value in model.store.setPrefs { $0.mode = value } }
        )
        let ball = Binding<Bool>(
            get: { model.prefs.ball },
            set: { on in model.store.setPrefs { $0.ball = on } }
        )
        return FormSection(t("操作方式")) {
            Picker(t("操作方式"), selection: mode) {
                Text(t("滑鼠模式")).tag(PointerMode.trackpad)
                Text(t("觸控模式")).tag(PointerMode.touch)
            }
            .pickerStyle(.segmented)
            .listRowSeparator(.hidden)
            if model.prefs.mode == .trackpad {
                SpeedSlider(model: model)
            }
            FormRow(t("練習手勢"), "hand.draw") { practising = true }
            Toggle(t("連線時顯示浮球"), isOn: ball)
                .tint(.pdAccent)
                .accessibilityIdentifier("ball")
            if !model.prefs.ball {
                Text(t("關閉後，從左右邊緣往內滑開啟選單。"))
                    .font(.footnote)
                    .foregroundColor(.pdMuted)
            }
            FormRow(t("外觀"), "paintpalette") { sheet = .look }
                .accessibilityIdentifier("open-look")
        }
    }

    // MARK: What stays on this device

    private var device: some View {
        let pictures = Binding<Bool>(
            get: { model.prefs.autoPictures },
            set: { on in model.store.setPrefs { $0.autoPictures = on } }
        )
        let hardware = Binding<Bool>(
            get: { model.prefs.hardware },
            set: { on in model.store.setPrefs { $0.hardware = on } }
        )
        return FormSection(t("連線")) {
            FormRow(t("錄影"), "film") { sheet = .recordings }
                .accessibilityIdentifier("open-recordings")
            Toggle(t("自動取回電腦複製的圖片"), isOn: pictures)
                .tint(.pdAccent)
            Toggle(t("硬體加速"), isOn: hardware)
                .tint(.pdAccent)
                .accessibilityIdentifier("hardware")
        }
    }

    // MARK: About

    private var about: some View {
        FormSection(t("關於")) {
            // With an account the list is the same on all devices anyway.
            if !model.book.account {
                FormRow(t("用同步碼同步")) { sheet = .book }
                    .accessibilityIdentifier("open-book")
            }
            InfoRow(t("版本"), "\(AppInfo.version) (\(AppInfo.build))")
                .contentShape(Rectangle())
                .onTapGesture(perform: tapVersion)
                .accessibilityAction(named: Text(t("開發者模式")), openDeveloper)
                .accessibilityIdentifier("version")
            Button { UIApplication.shared.open(AppInfo.website) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: "© 2026 JRYTW").foregroundColor(.pdInk)
                        Text(t("以 GPL-3.0 授權開放原始碼")).font(.footnote).foregroundColor(.pdMuted)
                        Text(verbatim: "desk.jrytw.com").font(.footnote).foregroundColor(.pdAccent)
                    }
                    Spacer()
                    Image(systemName: "arrow.up.right").foregroundColor(.pdMuted).accessibilityHidden(true)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint(t("開啟官網"))
            .accessibilityIdentifier("copyright")
        }
    }

    /// Seven quick taps show what is not meant for everyday use.
    private func tapVersion() {
        let now = Date()
        let goesOn = lastTap.map { now.timeIntervalSince($0) < 1.5 } ?? false
        taps = goesOn ? taps + 1 : 1
        lastTap = now
        if taps >= 7 { openDeveloper() }
    }

    private func openDeveloper() {
        taps = 0
        guard !developer else { return }
        withAnimation(Skin.isCalm ? nil : .default) { developer = true }
        UIAccessibility.post(notification: .announcement, argument: t("開發者模式"))
    }

    // MARK: Developer

    private var advanced: some View {
        FormSection(t("開發者")) {
            TextField("https://desk.example.com", text: $address)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit { _ = saveServer() }
                .accessibilityLabel(t("伺服器的網址"))
                .accessibilityIdentifier("server")
            if !error.isEmpty {
                Text(error)
                    .font(.footnote)
                    .foregroundColor(.pdDanger)
            }
            InfoRow(t("伺服器"), statusText)
            if model.prefs.server != nil, let builtIn = AppInfo.server {
                FormRow(t("改回預設")) {
                    address = builtIn.origin
                    error = ""
                    model.setServer(nil)
                }
            }
            FormRow(t("關閉開發者模式")) {
                if saveServer() { withAnimation(Skin.isCalm ? nil : .default) { developer = false } }
            }
            .accessibilityIdentifier("developer-off")
        }
    }

    /// False when the text is no address; the page then stays open.
    private func saveServer() -> Bool {
        guard page == .all, developer else { return true }
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        error = ""
        if text.isEmpty {
            if model.prefs.server != nil { model.setServer(nil) }
            return true
        }
        do {
            let server = try ServerAddress(text)
            address = server.origin
            if server != model.server { model.setServer(server) }
            return true
        } catch let failure as ServerAddressError {
            error = Failures.text(failure).line
        } catch {
            self.error = Failures.text(ServerAddressError.invalid).line
        }
        UIAccessibility.post(notification: .announcement, argument: error)
        return false
    }

    private var statusText: String {
        switch model.serverStatus {
        case .online: return t("已連線")
        case .checking: return t("連線中…")
        case .offline: return t("離線")
        case .unset: return t("未設定")
        }
    }
}

// MARK: Updates

/// Covers the first page for as long as the server asks for a newer version.
struct ForcedUpdatePage: View {
    @ObservedObject var model: AppModel

    var body: some View {
        FormPage(title: t("需要更新"), onDone: nil) {
            Section {
                Text(t("要更新才能繼續使用"))
                    .foregroundColor(.pdMuted)
                    .listRowBackground(Color.clear)
            }
            UpdatePart(model: model)
        }
        .accessibilityIdentifier("forced-update")
    }
}

private struct UpdatePart: View {
    @ObservedObject var model: AppModel
    @State private var note = ""

    private var updates: UpdateCenter { model.updates }

    var body: some View {
        FormSection(t("更新")) {
            switch model.update {
            case .off:
                EmptyView()
            case .unknown:
                checkButton(t("檢查更新"))
            case .checking:
                BusyLine(text: t("正在檢查…"))
            case .current:
                InfoRow(t("已是最新版本"), "\(AppInfo.version) (\(AppInfo.build))")
                checkButton(t("再檢查一次"))
            case let .failed(text):
                Text(text).foregroundColor(.pdDanger)
                checkButton(t("再試一次"))
            case let .available(release):
                available(release)
            }
        }
    }

    private func checkButton(_ title: String) -> some View {
        FormRow(title) {
            Task { await updates.check() }
        }
        .accessibilityIdentifier("check-update")
    }

    @ViewBuilder
    private func available(_ release: UpdateInfo.Release) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("JRYDesk " + release.label)
                .font(.headline)
            ForEach(Array(release.notes.enumerated()), id: \.offset) { _, line in
                Text("・" + line)
                    .font(.callout)
                    .foregroundColor(.pdMuted)
            }
            if !Self.runs(release.minOS) {
                Text(t("需要 iOS {version}", ["version": release.minOS]))
                    .font(.callout)
                    .foregroundColor(.pdDanger)
            }
        }
        .accessibilityElement(children: .combine)
        FormRow(t("在 SideStore 開啟"), "square.and.arrow.down") { open(.sidestore) }
        FormRow(t("在 AltStore 開啟"), "square.and.arrow.down") { open(.altstore) }
        if let source = updates.sourceURL {
            FormRow(t("複製來源網址"), "doc.on.doc") {
                UIPasteboard.general.string = source.absoluteString
                say(t("已複製"))
            }
        }
        if let file = updates.downloadURL(release) {
            FormRow(t("下載 IPA") + " (" + formatBytes(release.ipa.size) + ")", "arrow.down.circle") {
                UIApplication.shared.open(file)
            }
        }
        if !note.isEmpty {
            Text(note)
                .font(.footnote)
                .foregroundColor(.pdMuted)
        }
    }

    private static func runs(_ wanted: String) -> Bool {
        let parts = wanted.split(separator: ".").compactMap { Int($0) }
        let version = OperatingSystemVersion(
            majorVersion: parts.first ?? 0,
            minorVersion: parts.count > 1 ? parts[1] : 0,
            patchVersion: parts.count > 2 ? parts[2] : 0
        )
        return ProcessInfo.processInfo.isOperatingSystemAtLeast(version)
    }

    private func open(_ installer: UpdateCenter.Installer) {
        updates.open(installer) { say(t("沒有安裝 {name}", ["name": installer.name])) }
    }

    private func say(_ text: String) {
        note = text
        UIAccessibility.post(notification: .announcement, argument: text)
    }
}
