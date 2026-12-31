import JRYDeskCore
import SwiftUI

/// Password, waiting and failure: everything between the home screen and the picture, in front of the desktop
/// background of the computer.
struct ConnectView: View {
    @ObservedObject var model: AppModel
    @State private var showsAccount = false

    private var state: SessionState { model.state }

    /// What VoiceOver says when it goes on by itself. The forms move the focus instead.
    private var news: String {
        switch state.phase {
        case .connecting: return t("正在連線…")
        case .verifying: return t("正在驗證身分…")
        case .starting: return t("正在取得畫面…")
        case .waking: return t("正在喚醒電腦…")
        case .pending: return t("等待對方接受")
        case .auth: return state.error.map { Failures.text($0).line } ?? t("輸入密碼")
        case .code: return state.error.map { Failures.text($0).line } ?? t("兩步驟驗證碼")
        case .ended: return state.error.map { Failures.text($0).line } ?? ""
        case .idle, .connected, .reconnecting: return ""
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button {
                    model.session.disconnect()
                } label: {
                    Image(systemName: "xmark")
                        .font(.body.weight(.semibold))
                }
                .buttonStyle(SlipStyle())
                .accessibilityLabel(state.phase == .ended ? t("關閉") : t("取消"))
                .accessibilityIdentifier("connect-back")
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            GeometryReader { room in
                ScrollView {
                    card
                        .frame(maxWidth: 420)
                        .padding(16)
                        .frame(maxWidth: .infinity, minHeight: room.size.height)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .background { backdrop }
        .sheet(isPresented: $showsAccount) { AccountPage(model: model) }
        .onAppear { announce(news) }
        .onChange(of: news) { announce($0) }
    }

    private func announce(_ text: String) {
        if !text.isEmpty { UIAccessibility.post(notification: .announcement, argument: text) }
    }

    private var backdrop: some View {
        Color.black
            .overlay(
                Image(uiImage: model.cover(state.hostId))
                    .resizable()
                    .scaledToFill()
                    .blur(radius: 24, opaque: true)
                    .opacity(0.75)
            )
            .clipped()
            .ignoresSafeArea()
            .accessibilityHidden(true)
    }

    private var card: some View {
        VStack(spacing: 20) {
            VStack(spacing: 4) {
                Text(state.hostName.isEmpty ? t("Windows 電腦") : state.hostName)
                    .font(.title2.weight(.bold))
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Text(HostID.format(state.hostId))
                    .font(.subheadline.monospacedDigit())
                    .foregroundColor(.pdMuted)
            }
            .accessibilityElement(children: .combine)
            step
        }
        .padding(20)
        .frame(maxWidth: .infinity)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    @ViewBuilder
    private var step: some View {
        switch state.phase {
        case .connecting:
            BusyLine(text: t("正在連線…"))
        case .verifying:
            BusyLine(text: t("正在驗證身分…"))
        case .starting:
            BusyLine(text: t("正在取得畫面…"))
        case .auth:
            LoginForm(model: model)
        case .code:
            CodeForm(model: model)
        case .waking:
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let left = secondsLeft(until: state.wakeUntil, now: context.date.timeIntervalSince1970 * 1000)
                BusyLine(text: t("正在喚醒電腦…（{n} 秒）", ["n": left]))
                    .monospacedDigit()
            }
        case .pending:
            BusyLine(text: t("等待對方接受"))
        case .ended:
            if let error = state.error {
                Failure(model: model, code: error) { showsAccount = true }
            }
        case .idle, .connected, .reconnecting:
            EmptyView()
        }
    }
}

private func secondsLeft(until: Double, now: Double) -> Int {
    guard until > now else { return 0 }
    return Int(((until - now) / 1000).rounded(.up))
}

struct BusyLine: View {
    let text: String

    var body: some View {
        HStack(spacing: 10) {
            ProgressView()
            Text(text)
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .combine)
    }
}

private struct Failure: View {
    let model: AppModel
    let code: FailureCode
    let onLicence: () -> Void

    /// The computer does not answer, so it may be asleep.
    private static let asleep: Set<FailureCode> = [
        .signalHostOffline, .noResponse, .endHostLeft, .endTimeout, .connectionLost, .wakeFailed,
    ]

    private var wakes: Bool {
        Self.asleep.contains(code) && model.wakeable(model.state.hostId) != nil
    }

    /// Only then iOS asks for a permission, and only plain http goes there.
    private var onLocalNetwork: Bool {
        code == .serverUnreachable && model.state.server?.secure == false
    }

    var body: some View {
        let (text, note, signIn) = Failures.ended(code, isOut: model.account.isOut)
        let wakes = wakes && !signIn
        VStack(spacing: 12) {
            VStack(spacing: 4) {
                Text(text.title)
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                if !note.isEmpty {
                    Text(note)
                        .font(.subheadline)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(text.hint)
                    .font(.footnote.monospacedDigit())
                    .foregroundColor(.pdMuted)
            }
            .multilineTextAlignment(.center)
            .padding(.bottom, 4)
            if signIn {
                Button(t("登入"), action: onLicence)
                    .buttonStyle(PaperButtonStyle(kind: .main))
                    .accessibilityIdentifier("sign-in-first")
            }
            if wakes {
                Button(t("喚醒電腦")) { model.wake(model.state.hostId) }
                    .buttonStyle(PaperButtonStyle(kind: .main))
                    .accessibilityIdentifier("wake")
            }
            Button(t("重新連線")) { model.session.retry() }
                .buttonStyle(PaperButtonStyle(kind: wakes || signIn ? .plain : .main))
            if code == .byeTimeLimit || code == .byeGuestLimit, model.account.info != nil {
                Button(t("輸入授權碼"), action: onLicence)
                    .buttonStyle(PaperButtonStyle(kind: .plain))
                    .accessibilityIdentifier("enter-licence")
            }
            if onLocalNetwork {
                Button(t("允許區域網路"), action: openSettings)
                    .buttonStyle(PaperButtonStyle(kind: .plain))
            }
        }
    }
}

@MainActor
func openSettings() {
    guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
    UIApplication.shared.open(url)
}

/// What went wrong, above the field that is asked for again.
private struct LoginNotice: View {
    let title: String
    let hint: String

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
            Spacer(minLength: 12)
            Text(hint)
                .font(.footnote.monospacedDigit())
        }
        .font(.subheadline)
        .foregroundColor(.pdDanger)
        .accessibilityElement(children: .combine)
    }
}

/// Second step of the login. The computer has proved by now that it knows the password.
private struct CodeForm: View {
    @ObservedObject var model: AppModel
    @State private var code = ""
    @State private var recovery = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let error = model.state.error {
                let text = Failures.text(error)
                LoginNotice(title: text.title, hint: text.hint)
            }
            TextField(recovery ? t("復原碼") : t("6 位數驗證碼"), text: $code)
                // iOS then offers the code of its own password app, or one that was just copied.
                .textContentType(.oneTimeCode)
                .keyboardType(recovery ? .asciiCapable : .numberPad)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .font(.title3.monospacedDigit())
                .focused($focused)
                .onSubmit(submit)
                .fieldBox()
                .accessibilityLabel(recovery ? t("復原碼") : t("兩步驟驗證碼"))
                .accessibilityIdentifier("code")
            Button(t("繼續"), action: submit)
                .buttonStyle(PaperButtonStyle(kind: .main))
                .accessibilityIdentifier("submit-code")
            Button(recovery ? t("使用驗證器 App") : t("使用復原碼")) {
                recovery.toggle()
                code = ""
                focused = true
            }
            .font(.subheadline)
            .foregroundColor(.pdAccent)
            .frame(maxWidth: .infinity, minHeight: 44)
        }
        .onAppear { focused = true }
        .onChange(of: code) { text in
            // The fields of six digits that people know send themselves.
            let digits = text.filter { $0 != " " && $0 != "-" }
            if !recovery, digits.count == 6, digits.allSatisfy(\.isNumber) { submit() }
        }
    }

    private func submit() {
        guard !code.trimmingCharacters(in: .whitespaces).isEmpty else {
            focused = true
            return
        }
        model.session.submitCode(code)
    }
}

private struct LoginForm: View {
    @ObservedObject var model: AppModel
    @State private var password = ""
    @State private var trust = false
    @State private var visible = false
    @FocusState private var focused: Bool

    private var state: SessionState { model.state }
    private var byPassword: Bool { state.methods.contains(.password) }
    private var byPrompt: Bool { state.methods.contains(.prompt) }

    var body: some View {
        // Redrawn every second for the two countdowns.
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let now = context.date.timeIntervalSince1970 * 1000
            form(
                wait: secondsLeft(until: state.lockedUntil, now: now),
                promptWait: secondsLeft(until: state.promptBlockedUntil, now: now)
            )
        }
    }

    private func form(wait: Int, promptWait: Int) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if let error = state.error {
                let text = Failures.text(error)
                LoginNotice(title: text.title, hint: text.hint)
            }
            if byPassword {
                passwordFields(wait: wait)
            }
            if state.error == .authLocked, model.store.remembers(state.hostId) {
                Button(t("使用先前的登入")) {
                    model.session.retry()
                }
                .buttonStyle(PaperButtonStyle(kind: .plain))
                .disabled(wait > 0)
            }
            if byPrompt {
                Button(promptWait > 0 ? t("{time}後可再請求", ["time": clock(promptWait)]) : t("請對方接受")) {
                    model.session.requestAccept()
                }
                .buttonStyle(PaperButtonStyle(kind: byPassword ? .plain : .main))
                .disabled(promptWait > 0)
            }
            if !byPassword && !byPrompt {
                Text(t("這台電腦不接受新的連線（PD-205）"))
                    .foregroundColor(.pdMuted)
            }
        }
    }

    @ViewBuilder
    private func passwordFields(wait: Int) -> some View {
        HStack(spacing: 0) {
            passwordField
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .focused($focused)
                .onSubmit { submit(wait: wait) }
                .accessibilityLabel(t("密碼"))
                .accessibilityIdentifier("password")
            IconButton(symbol: visible ? "eye.slash" : "eye", label: visible ? t("隱藏密碼") : t("顯示密碼")) {
                visible.toggle()
                // The other kind of field is a new one and would lose the keyboard.
                focused = true
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .frame(minHeight: 50)
        .background(Color.pdRaise, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .edged(12)
        Toggle(isOn: $trust) {
            VStack(alignment: .leading, spacing: 1) {
                Text(t("記住登入"))
                Text(t("需要無人值守密碼"))
                    .font(.footnote)
                    .foregroundColor(.pdMuted)
            }
        }
        .tint(.pdAccent)
        Button(wait > 0 ? t("{time}後可再試", ["time": clock(wait)]) : t("連線")) {
            submit(wait: wait)
        }
        .buttonStyle(PaperButtonStyle(kind: .main))
        .disabled(wait > 0)
        .accessibilityIdentifier("login")
    }

    @ViewBuilder
    private var passwordField: some View {
        if visible {
            TextField(t("密碼"), text: $password)
        } else {
            SecureField(t("密碼"), text: $password)
        }
    }

    private func submit(wait: Int) {
        guard wait == 0 else { return }
        guard !password.isEmpty else {
            focused = true
            return
        }
        model.session.submitPassword(password, trust: trust)
    }

    private func clock(_ seconds: Int) -> String {
        guard seconds >= 60 else { return t("{n} 秒", ["n": seconds]) }
        let rest = seconds % 60
        return t("{m} 分 {s} 秒", ["m": seconds / 60, "s": rest < 10 ? "0\(rest)" : "\(rest)"])
    }
}
