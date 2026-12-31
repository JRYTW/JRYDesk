import JRYDeskCore
import SwiftUI

enum PanelPage: Hashable {
    case pointer, display, quality, clipboard, files, chat, actions, stats, privacy, tunnel, pads

    var title: String {
        switch self {
        case .pointer: return t("輸入模式")
        case .display: return t("螢幕")
        case .quality: return t("畫質")
        case .clipboard: return t("剪貼簿")
        case .files: return t("檔案")
        case .chat: return t("聊天")
        case .actions: return t("動作")
        case .stats: return t("連線資訊")
        case .privacy: return t("黑屏")
        case .tunnel: return t("TCP 通道")
        case .pads: return t("虛擬按鍵")
        }
    }

    func isAllowed(by permissions: Permissions) -> Bool {
        switch self {
        case .clipboard: return permissions.clipboard
        case .files: return permissions.files
        case .actions: return permissions.input || permissions.system
        case .privacy: return permissions.privacy
        case .tunnel: return permissions.tunnel
        case .pads: return permissions.input
        case .pointer, .display, .quality, .chat, .stats: return true
        }
    }

    /// Lists that are worth the whole height.
    var isTall: Bool {
        self == .files || self == .chat || self == .tunnel
    }
}

/// What the panel asks of the remote screen that presents it.
@MainActor
struct PanelActions {
    var close: () -> Void
    var openKeyboard: () -> Void
    var openHelp: () -> Void
    var openBoard: () -> Void
    /// The mouse as buttons over the picture.
    var openMouse: () -> Void
    var editPads: (PadSet) -> Void
    var expand: () -> Void
}

struct PanelView: View {
    @ObservedObject var model: AppModel
    let actions: PanelActions
    @State private var path: [PanelPage]

    init(model: AppModel, actions: PanelActions, page: PanelPage? = nil) {
        self.model = model
        self.actions = actions
        _path = State(initialValue: page.map { [$0] } ?? [])
    }

    var body: some View {
        NavigationStack(path: $path) {
            PanelMenu(model: model, actions: actions, onOpen: open)
                .navigationTitle(model.state.hostName)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { closeButton }
                .navigationDestination(for: PanelPage.self) { page in
                    PanelPageView(page: page, model: model, actions: actions)
                        .navigationTitle(page.title)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar { closeButton }
                }
        }
        .overlay(alignment: .top) {
            ToastStack(toasts: model.state.toasts, moving: model.files.moving, model: model)
                .padding(10)
        }
        .skinned()
        .onChange(of: model.state.permissions) { permissions in
            // The computer took a permission away while its page was open.
            path.removeAll { !$0.isAllowed(by: permissions) }
        }
    }

    private var closeButton: some ToolbarContent {
        ToolbarItem(placement: .navigationBarTrailing) {
            Button(action: actions.close) {
                Image(systemName: "xmark")
                    .font(.body.weight(.semibold))
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel(t("關閉"))
            .accessibilityIdentifier("panel-close")
        }
    }

    private func open(_ page: PanelPage) {
        if page.isTall { actions.expand() }
        path.append(page)
    }
}

private struct PanelPageView: View {
    let page: PanelPage
    @ObservedObject var model: AppModel
    let actions: PanelActions

    var body: some View {
        ZStack {
            Color.pdBackground.ignoresSafeArea()
            switch page {
            case .chat:
                ChatPage(model: model)
            case .files:
                FilesPage(model: model)
            default:
                ScrollView {
                    simplePage
                        .padding(18)
                        .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
    }

    @ViewBuilder
    private var simplePage: some View {
        switch page {
        case .pointer: PointerPage(model: model, onButtons: actions.openMouse)
        case .display: DisplayPage(model: model)
        case .quality: QualityPage(model: model)
        case .clipboard: ClipboardPage(model: model)
        case .actions: ActionsPage(model: model, onDone: actions.close)
        case .stats: StatsPage(model: model)
        case .privacy: PrivacyPage(model: model, onDone: actions.close)
        case .tunnel: TunnelPage(model: model)
        case .pads: PadsPage(model: model, onEdit: actions.editPads, onDone: actions.close)
        case .files, .chat: EmptyView()
        }
    }
}

struct Tile: View {
    let symbol: String
    let label: String
    /// The state of what is behind it.
    var note = ""
    var allowed = true
    var isOn = false
    var badge = 0
    var danger = false
    /// Only for members: says so next to the label.
    var isPro = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 5) {
                Image(systemName: symbol)
                    .font(.title3.weight(.semibold))
                    .frame(height: 26)
                    .foregroundColor(iconColor)
                HStack(spacing: 3) {
                    Text(label)
                        .font(.footnote.weight(.semibold))
                        .multilineTextAlignment(.center)
                        .minimumScaleFactor(0.8)
                    if isPro { PlanBadge(plan: .paid).fixedSize() }
                }
                if !(allowed && note.isEmpty) {
                    Text(allowed ? note : t("未開放"))
                        .font(.caption2.monospacedDigit())
                        .foregroundColor(isOn && allowed ? .pdOnAccent : .pdMuted)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
            }
            .foregroundColor(textColor)
            .padding(.vertical, 8)
            .padding(.horizontal, 2)
            .frame(maxWidth: .infinity, minHeight: 88)
        }
        .buttonStyle(PaperCardStyle(fill: fill, radius: 14))
        .overlay(alignment: .topTrailing) { badgeView }
        .disabled(!allowed)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(spokenValue)
        .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(.default, action)
    }

    @ViewBuilder
    private var badgeView: some View {
        if badge > 0 {
            Text(badge > 99 ? "99+" : "\(badge)")
                .font(.caption.weight(.bold).monospacedDigit())
                .foregroundColor(.pdOnSun)
                .padding(.horizontal, 6)
                .frame(minWidth: 22, minHeight: 22)
                .paper(.pdSun, radius: 11, lift: 0.3)
                .padding(4)
        }
    }

    private var spokenValue: String {
        if !allowed { return t("電腦未開放") }
        return badge > 0 ? t("{n} 則未讀訊息", ["n": badge]) : note
    }

    private var iconColor: Color {
        if !allowed { return .pdMuted }
        if danger { return .pdDanger }
        return isOn ? .pdOnAccent : .pdAccent
    }

    private var textColor: Color {
        if !allowed { return .pdMuted }
        if danger { return .pdDanger }
        return isOn ? .pdOnAccent : .pdInk
    }

    private var fill: Color {
        if !allowed { return .pdRaise }
        if danger { return .pdDangerBackground }
        return isOn ? .pdAccent : .pdSurface
    }
}
