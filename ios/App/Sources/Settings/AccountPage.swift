import JRYDeskCore
import SwiftUI
import UIKit

/// Signing in, the licence, the devices of the account.
struct AccountPage: View {
    private enum Question {
        case device(AccountDevice), licence, erase

        var title: String {
            switch self {
            case let .device(device): return t("要登出「{name}」嗎？", ["name": device.name])
            case .licence: return t("要移除授權碼嗎？")
            case .erase: return t("要刪除帳戶嗎？")
            }
        }

        var yes: String {
            switch self {
            case .device: return t("登出")
            case .licence: return t("移除")
            case .erase: return t("刪除帳戶")
            }
        }
    }

    @ObservedObject var model: AppModel
    @State private var licence = ""
    @State private var question: Question?
    @Environment(\.dismiss) private var dismiss

    private var account: AccountState { model.account }
    private var asksForDevices: Bool { account.signedIn && account.devices == nil && !account.busy && account.error == nil }

    var body: some View {
        FormPage(title: t("帳戶"), onDone: { dismiss() }) {
            if let error = account.error {
                FormError(text: Failures.text(error).line)
            }
            if account.me != nil {
                Section {
                    MemberCard(plan: account.plan, holder: account.title, note: memberNote)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
            }
            FormSection {
                AccountLine(account: account, showsMail: true)
                if account.signedIn {
                    FormRow(t("登出")) { model.accounts.signOut() }
                        .disabled(account.busy)
                } else if account.info?.signIn == true {
                    FormRow(t("使用 Google 登入"), "person.crop.circle.badge.checkmark") { model.signIn() }
                        .disabled(account.busy)
                        .accessibilityIdentifier("sign-in")
                }
            }
            licencePart
            if account.signedIn {
                devices
                FormSection {
                    FormRow(t("刪除帳戶"), danger: true) { question = .erase }
                        .disabled(account.busy)
                }
            }
        }
        .confirmationDialog(
            question?.title ?? "",
            isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } }),
            titleVisibility: .visible,
            presenting: question
        ) { question in
            Button(question.yes, role: .destructive) { agree(question) }
            Button(t("取消"), role: .cancel) {}
        } message: { question in
            if case .erase = question { Text(t("帳戶、裝置和同步的電腦清單會從伺服器刪除，無法復原。")) }
        }
        .onAppear {
            model.accounts.clearError()
            if account.signedIn { model.accounts.loadDevices() }
        }
        .onChange(of: asksForDevices) { asks in
            if asks { model.accounts.loadDevices() }
        }
        .onChange(of: account.me?.licence?.hint) { hint in
            guard hint != nil else { return }
            licence = ""
            UIAccessibility.post(notification: .announcement, argument: t("授權碼已啟用"))
        }
        .onChange(of: account.signedIn) { signedIn in
            if signedIn { UIAccessibility.post(notification: .announcement, argument: t("已登入")) }
        }
    }

    private func agree(_ question: Question) {
        switch question {
        case let .device(device): model.accounts.removeDevice(device.id)
        case .licence: model.accounts.removeLicence()
        case .erase: model.accounts.deleteAccount()
        }
    }

    // MARK: Licence

    @ViewBuilder
    private var licencePart: some View {
        if let known = account.me?.licence {
            FormSection(t("授權碼")) {
                InfoRow("…" + known.hint, planLine(known.plan, known.until))
                FormRow(t("移除"), danger: true) { question = .licence }
                    .disabled(account.busy)
            }
        } else {
            FormSection(t("授權碼")) {
                TextField("XXXXX-XXXXX-XXXXX-XXXXX", text: $licence)
                    .font(.body.monospaced())
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .keyboardType(.asciiCapable)
                    .submitLabel(.go)
                    .onSubmit(redeem)
                    .onChange(of: licence) { typed in
                        let made = Licence.format(typed)
                        if made != typed { licence = made }
                    }
                    .accessibilityLabel(t("授權碼"))
                    .accessibilityIdentifier("licence")
                FormRow(t("啟用"), action: redeem)
                    .disabled(account.busy || licence.isEmpty)
                    .accessibilityIdentifier("licence-go")
            }
        }
    }

    private func redeem() {
        if !licence.isEmpty { model.accounts.redeem(licence) }
    }

    private var memberNote: String {
        guard account.plan != .free else { return "" }
        guard let until = account.me?.until else { return t("永久有效") }
        return t("{date} 到期", ["date": formatDay(until)])
    }

    private func planLine(_ plan: Plan, _ until: Double?) -> String {
        guard let until else { return plan.name }
        return t("{plan}，到 {date}", ["plan": plan.name, "date": formatDay(until)])
    }

    // MARK: Devices

    private var devices: some View {
        FormSection(t("裝置")) {
            if let list = account.devices {
                ForEach(list) { device in
                    row(device)
                }
            } else if account.busy {
                BusyLine(text: t("讀取中…"))
            }
        }
    }

    private func row(_ device: AccountDevice) -> some View {
        HStack(spacing: 12) {
            HStack(spacing: 12) {
                Image(systemName: Self.symbol(device.kind))
                    .foregroundColor(.pdAccent)
                    .frame(width: 26)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(device.name)
                    Text(note(device))
                        .font(.footnote)
                        .foregroundColor(.pdMuted)
                }
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
            if !device.current {
                IconButton(symbol: "rectangle.portrait.and.arrow.right", label: t("登出 {name}", ["name": device.name])) { question = .device(device) }
                    .disabled(account.busy)
            }
        }
    }

    private func note(_ device: AccountDevice) -> String {
        if device.current { return t("這台裝置") }
        return device.online ? t("上線") : t("上次使用：{date}", ["date": formatDay(device.seenAt)])
    }

    private static func symbol(_ kind: AccountDevice.Kind) -> String {
        switch kind {
        case .windows: return "display"
        case .web: return "globe"
        case .ios, .android: return "iphone"
        }
    }
}

/// Picture, name and 方案.
struct AccountLine: View {
    let account: AccountState
    var showsMail = false

    var body: some View {
        HStack(spacing: 12) {
            AvatarView(picture: account.me?.account?.picture)
            VStack(alignment: .leading, spacing: 1) {
                Text(account.title)
                    .font(.body.weight(.semibold))
                    .lineLimit(2)
                if showsMail {
                    if let mail = account.me?.account?.email, !mail.isEmpty, mail != account.title {
                        Text(mail)
                            .font(.footnote)
                            .foregroundColor(.pdMuted)
                    }
                } else if account.me != nil {
                    PlanBadge(plan: account.plan)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

extension AccountState {
    var title: String {
        guard let who = me?.account else { return me?.licence == nil ? t("未登入") : t("授權碼") }
        return who.name.isEmpty ? who.email : who.name
    }
}

/// The picture of the account, or a figure for nobody.
struct AvatarView: View {
    let picture: Data?
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 32

    var body: some View {
        Group {
            if let image = picture.flatMap(UIImage.init(data:)) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                Image(systemName: "person.crop.circle.fill")
                    .resizable()
                    .scaledToFit()
                    .foregroundColor(.pdMuted)
            }
        }
        .frame(width: min(size, 56), height: min(size, 56))
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}
