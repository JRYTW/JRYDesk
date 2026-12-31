import JRYDeskCore
import SwiftUI

/// What was typed on the home screen.
struct ConnectForm: Equatable {
    var address = ""
    var error = ""
}

struct HomeView: View {
    @ObservedObject var model: AppModel
    @Binding var form: ConnectForm
    @State private var sheet: Sheet?
    @State private var scanning = false
    @State private var scanned: ScannedCode?
    @State private var shelf = Shelf.recent
    #if DEBUG
    @State private var showsTutorial = false
    #endif

    private enum Shelf { case recent, favourites, near }

    private enum Sheet: Identifiable {
        case host(KnownHost), settings, update, account, cast
        /// With the code to join, when one was scanned.
        case book(String?)

        var id: String {
            switch self {
            case let .host(host): return host.id
            case .settings: return "settings"
            case .update: return "update"
            case .account: return "account"
            case .cast: return "cast"
            case .book: return "book"
            }
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    entry
                    if let version = model.updateOffer {
                        UpdateRow(version: version, onClose: model.closeUpdateOffer) {
                            model.closeUpdateOffer()
                            sheet = .update
                        }
                    }
                    computers
                    CastRow { sheet = .cast }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 28)
                .frame(maxWidth: 760)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.pdBackground.ignoresSafeArea())
            .navigationTitle("JRYDesk")
            .toolbar {
                // Nothing on a server that is too old for accounts.
                ToolbarItem(placement: .navigationBarLeading) {
                    if model.account.info != nil { who }
                }
                ToolbarItemGroup(placement: .navigationBarTrailing) {
                    Button { scanning = true } label: { Image(systemName: "qrcode.viewfinder") }
                        .accessibilityLabel(t("掃描 QR code"))
                        .accessibilityIdentifier("scan")
                    Button { sheet = .settings } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel(t("設定"))
                        .accessibilityIdentifier("settings")
                }
            }
        }
        // New colours and words reach everything; the sheet above stays open.
        .id(model.prefs.look)
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case let .host(host): HostSheet(model: model, host: host)
            case .settings: SettingsView(model: model)
            case .update: SettingsView(model: model, page: .update)
            case .account: AccountPage(model: model)
            case .cast: CastPage(model: model) { self.sheet = .account }
            case let .book(code): BookPage(model: model, joining: code)
            }
        }
        .overlay {
            if model.mustUpdate { ForcedUpdatePage(model: model) } else if model.unlocks { UnlockView(model: model) }
        }
        .onChange(of: model.mustUpdate) { must in
            if must { (sheet, scanning) = (nil, false) }
        }
        .fullScreenCover(isPresented: $scanning, onDismiss: useScanned) {
            ScannerScreen { code in
                scanned = code
                scanning = false
            }
        }
        .onAppear { model.watchPresence(model.isActive) }
        .onDisappear { model.watchPresence(false) }
        .onChange(of: model.isActive) { active in model.watchPresence(active) }
        // The question is asked again whenever somebody comes back to the app, and once a minute meanwhile.
        .task(id: model.isActive) {
            guard model.isActive else { return }
            model.checkForUpdates()
            while !Task.isCancelled {
                await model.checkServer()
                try? await Task.sleep(nanoseconds: 60_000_000_000)
            }
        }
        #if DEBUG
        .fullScreenCover(isPresented: $showsTutorial) {
            TutorialScreen(mode: model.prefs.mode, speed: 1) { showsTutorial = false }
                .ignoresSafeArea()
        }
        .onAppear {
            if let demo = model.demo, [.settings, .recordings, .account, .signedOut, .look].contains(demo) { sheet = .settings }
            if model.demo == .update { sheet = .update }
            if model.demo == .sync || model.demo == .syncOn { sheet = .book(nil) }
            if model.demo == .syncJoin { sheet = .book("jrydesk-sync:https://desk.example.com#ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567") }
            if model.demo == .hostSheet, let host = model.hosts.first { sheet = .host(host) }
            if model.demo == .tutorial { showsTutorial = true }
        }
        #endif
    }

    // MARK: Entry

    private var who: some View {
        Button { sheet = .account } label: {
            HStack(spacing: 8) {
                AvatarView(picture: model.account.me?.account?.picture)
                HStack(spacing: 6) {
                    Text(model.account.title)
                        .font(.footnote.weight(.semibold))
                        .foregroundColor(.pdInk)
                    if model.account.me != nil {
                        PlanBadge(plan: model.account.plan).fixedSize()
                    }
                }
                .lineLimit(1)
                .frame(maxWidth: 190, alignment: .leading)
                .fixedSize(horizontal: true, vertical: false)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint(t("帳戶"))
        .accessibilityIdentifier("account")
    }

    private var entry: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                AddressField(text: $form.address, onSubmit: submit)
                    .frame(maxWidth: .infinity, minHeight: 44)
                Button(t("連線"), action: submit)
                    .font(.body.weight(.semibold))
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.roundedRectangle(radius: 10))
                    .controlSize(.regular)
                    .foregroundColor(.pdOnAccent)
                    .accessibilityIdentifier("connect")
            }
            .padding(.leading, 14)
            .padding(.trailing, 8)
            .padding(.vertical, 6)
            .background(Color.pdSurface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            if !form.error.isEmpty {
                Text(form.error)
                    .font(.footnote)
                    .foregroundColor(.pdDanger)
                    .padding(.horizontal, 14)
                    .accessibilityIdentifier("entry-error")
            } else if model.serverStatus == .offline {
                Label(t("連不上伺服器"), systemImage: "wifi.slash")
                    .font(.footnote)
                    .foregroundColor(.pdMuted)
                    .padding(.horizontal, 14)
            }
        }
        .onChange(of: form.address) { _ in form.error = "" }
    }

    /// Not before the camera is gone: nothing else can be presented until then.
    private func useScanned() {
        switch scanned {
        case let .computer(link):
            show(model.connect(scanned: link))
        case let .sync(text):
            // Who scans a code for a computer has not asked to share the list, so the page asks first.
            sheet = .book(text)
        case nil:
            break
        }
        scanned = nil
    }

    private func submit() {
        show(model.connect(typed: form.address))
    }

    private func open(_ host: KnownHost) {
        show(model.connect(DeskAddress(hostId: host.id, server: host.server)))
    }

    private func show(_ failure: AppModel.ConnectFailure?) {
        switch failure {
        case nil:
            // A pasted link carries a one-time password, which must not stay on the screen.
            if (try? DeskAddress(form.address))?.password != nil { form.address = "" }
            form.error = ""
        case let .text(text):
            form.error = text.line
        case .noServer:
            form.error = t("請掃描電腦上的 QR code（PD-608）")
        }
        if failure != nil {
            UIAccessibility.post(notification: .announcement, argument: form.error)
        }
    }

    // MARK: Computers

    private var computers: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(t("遠端裝置"))
                    .font(.title3.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 12)
                Picker(t("篩選"), selection: $shelf) {
                    Text(t("最近")).tag(Shelf.recent)
                    Text(t("最愛")).tag(Shelf.favourites)
                    Text(t("探索")).tag(Shelf.near)
                }
                .pickerStyle(.segmented)
                .fixedSize()
            }
            let shown = shelf == .recent ? model.hosts : model.hosts.filter { $0.favorite }
            if shelf == .near {
                NearDevices(finder: model.finder, active: model.isActive, cover: model.cover, alias: { model.store.host($0)?.displayName }) {
                    show(model.connect(DeskAddress(hostId: $0.hostId, server: $0.server)))
                }
            } else if model.hosts.isEmpty, shelf == .recent {
                NoComputers { scanning = true }
            } else if shown.isEmpty {
                Text(t("還沒有最愛的電腦"))
                    .font(.callout)
                    .foregroundColor(.pdMuted)
                    .frame(maxWidth: .infinity, minHeight: 120)
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 14)], spacing: 20) {
                    ForEach(shown) { host in
                        HostCard(
                            host: host,
                            cover: model.cover(host.id),
                            online: model.online[host.id],
                            onWake: model.wakeable(host.id) == nil ? nil : { model.wake(host.id) },
                            onOpen: { open(host) },
                            onEdit: { sheet = .host(host) },
                            onFavourite: { model.store.setFavorite(host.id, !host.favorite) }
                        )
                    }
                }
            }
        }
    }
}

private struct UpdateRow: View {
    let version: String
    let onClose: () -> Void
    let action: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button(action: action) {
                HStack(spacing: 12) {
                    Image(systemName: "arrow.down.circle.fill")
                        .foregroundColor(.pdAccent)
                        .accessibilityHidden(true)
                    Text(t("可更新到 {version}", ["version": version]))
                    Spacer(minLength: 0)
                }
                .padding(.leading, 14)
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("update-slip")
            IconButton(symbol: "xmark", label: t("關閉"), action: onClose)
                .padding(.trailing, 2)
        }
        .paper(radius: 14)
    }
}

/// Before there is any computer.
private struct NoComputers: View {
    let onScan: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "desktopcomputer")
                .font(.system(size: 44, weight: .light))
                .foregroundColor(.pdMuted)
                .accessibilityHidden(true)
            Text(t("還沒有裝置"))
                .font(.title3.weight(.semibold))
            Text(t("在電腦上開啟 JRYDesk，再掃描 QR code"))
                .font(.callout)
                .foregroundColor(.pdMuted)
                .multilineTextAlignment(.center)
            Button(t("掃描 QR code"), action: onScan)
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 48)
    }
}

/// Devices on the same network.
private struct NearDevices: View {
    @ObservedObject var finder: Finder
    let active: Bool
    let cover: (String) -> UIImage
    let alias: (String) -> String?
    let onOpen: (NearDevice) -> Void

    var body: some View {
        Group {
            if finder.found.isEmpty {
                VStack(spacing: 12) {
                    ProgressView()
                    Text(t("正在尋找同一個區域網路的裝置…"))
                        .font(.callout)
                        .foregroundColor(.pdMuted)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity, minHeight: 140)
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 14)], spacing: 20) {
                    ForEach(finder.found) { device in
                        Button { onOpen(device) } label: { card(device) }
                            .buttonStyle(PressedStyle())
                            .accessibilityElement(children: .combine)
                            .accessibilityHint(t("連線到這台電腦"))
                    }
                }
            }
        }
        .onAppear { finder.look(active) }
        .onChange(of: active) { finder.look($0) }
        .onDisappear { finder.look(false) }
    }

    private func card(_ device: NearDevice) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            CoverView(image: cover(device.hostId))
            VStack(alignment: .leading, spacing: 1) {
                Text(alias(device.hostId) ?? device.name)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Label(HostID.format(device.hostId), systemImage: device.system == .android ? "candybarphone" : "desktopcomputer")
                    .font(.caption.monospacedDigit())
                    .foregroundColor(.pdMuted)
                    .lineLimit(1)
            }
            .padding(.leading, 2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

// MARK: Cards

private struct HostCard: View {
    let host: KnownHost
    let cover: UIImage
    /// Nil when nobody knows.
    let online: Bool?
    /// Nil when it cannot be woken from here.
    let onWake: (() -> Void)?
    let onOpen: () -> Void
    let onEdit: () -> Void
    let onFavourite: () -> Void

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 8) {
                CoverView(image: cover)
                    .saturation(online == false ? 0 : 1)
                    .opacity(online == false ? 0.55 : 1)
                    .overlay(alignment: .topLeading) { state }
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 4) {
                        Text(host.displayName)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                        if host.favorite {
                            Image(systemName: "star.fill")
                                .font(.caption2)
                                .foregroundColor(.pdSun)
                                .accessibilityLabel(t("最愛"))
                        }
                    }
                    Text(host.lastAt > 0 ? relativeTime(host.lastAt) : HostID.format(host.id))
                        .font(.caption.monospacedDigit())
                        .foregroundColor(.pdMuted)
                        .lineLimit(1)
                }
                .padding(.leading, 2)
                .padding(.trailing, 40)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressedStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(t("連線到這台電腦"))
        .contextMenu { items }
        .overlay(alignment: .bottomTrailing) {
            Menu { items } label: {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.semibold))
                    .foregroundColor(.pdMuted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(t("{name} 的選項", ["name": host.displayName]))
        }
    }

    @ViewBuilder
    private var state: some View {
        if let online {
            HStack(spacing: 5) {
                Circle().fill(online ? Color.pdOnline : Color.pdOffline).frame(width: 7, height: 7).accessibilityHidden(true)
                Text(online ? t("上線") : t("離線"))
            }
                .font(.caption2.weight(.semibold))
                .foregroundColor(online ? .pdInk : .pdMuted)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .paper(radius: 10)
                .padding(6)
        }
    }

    @ViewBuilder
    private var items: some View {
        Button(action: onOpen) { Label(t("連線"), systemImage: "play.fill") }
        if let onWake {
            Button(action: onWake) { Label(t("喚醒並連線"), systemImage: "power") }
        }
        Button(action: onFavourite) {
            Label(host.favorite ? t("從最愛移除") : t("加入最愛"), systemImage: host.favorite ? "star.slash" : "star")
        }
        Button(action: onEdit) { Label(t("編輯"), systemImage: "pencil") }
    }
}

/// The desktop background of a computer.
struct CoverView: View {
    let image: UIImage

    var body: some View {
        Color.pdRaise
            .aspectRatio(16 / 10, contentMode: .fit)
            .overlay(Image(uiImage: image).resizable().scaledToFill())
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.pdLine, lineWidth: 0.5))
            .accessibilityHidden(true)
    }
}

struct PressedStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !Skin.isCalm ? 0.97 : 1)
            .opacity(configuration.isPressed ? 0.8 : 1)
            .animation(Skin.isCalm ? nil : .easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

@MainActor
func relativeTime(_ epochMs: Double) -> String {
    let minutes = Int(max(0, Date().timeIntervalSince1970 - epochMs / 1000) / 60)
    if minutes < 1 { return t("剛剛") }
    if minutes < 60 { return t("{n} 分鐘前", ["n": minutes]) }
    if minutes < 24 * 60 { return t("{n} 小時前", ["n": minutes / 60]) }
    if minutes < 7 * 24 * 60 { return t("{n} 天前", ["n": minutes / 1440]) }
    return formatDay(epochMs)
}

@MainActor
func formatDay(_ epochMs: Double) -> String {
    Date(timeIntervalSince1970: epochMs / 1000).formatted(Date.FormatStyle(date: .numeric, time: .omitted, locale: Skin.shared.locale))
}

@MainActor
func formatTime(_ epochMs: Double) -> String {
    Date(timeIntervalSince1970: epochMs / 1000).formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: Skin.shared.locale))
}
