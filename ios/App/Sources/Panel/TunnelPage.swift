import JRYDeskCore
import SwiftUI

/// A port of this phone that leads to a program only the computer can reach.
struct TunnelPage: View {
    @ObservedObject var model: AppModel
    @State private var localPort = ""
    @State private var host = "localhost"
    @State private var port = ""
    @State private var error = ""
    @State private var page: LocalPage?

    private var tunnel: TunnelState { model.tunnel }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(t("手機的 127.0.0.1 埠會連到遠端網路"))
                .font(.footnote)
                .foregroundColor(.pdMuted)
            ForEach(tunnel.rules) { rule in
                row(rule)
            }
            form
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fullScreenCover(item: $page) { page in
            WebPage(page: page) { self.page = nil }
        }
        #if DEBUG
        .onAppear {
            if model.demo == .browser { page = LocalPage(port: 8080, secure: false, title: "localhost:80") }
        }
        #endif
    }

    // MARK: Rules

    private func row(_ rule: TunnelRule) -> some View {
        let on = Binding<Bool>(get: { rule.on }, set: { wanted in
            change { rules in
                if let index = rules.firstIndex(where: { $0.id == rule.id }) { rules[index].on = wanted }
            }
        })
        let (text, bad) = status(rule)
        return VStack(alignment: .leading, spacing: 0) {
            Toggle(isOn: on) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "\(rule.host):\(rule.port)")
                        .font(.body.weight(.semibold))
                    Text(t("手機的 {address}", ["address": "127.0.0.1:\(rule.localPort)"]))
                        .font(.footnote.monospacedDigit())
                    Text(text)
                        .font(.footnote)
                        .foregroundColor(bad ? .pdDanger : .pdMuted)
                }
            }
            .tint(.pdAccent)
            .padding(.trailing, 10)
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                if tunnel.states[rule.id] == .on, rule.port != 3389 {
                    IconButton(symbol: "globe", label: t("在這裡打開網頁 {address}", ["address": "\(rule.host):\(rule.port)"]), tint: .pdAccent) {
                        page = LocalPage(port: rule.localPort, secure: rule.port == 443 || rule.port == 8443, title: "\(rule.host):\(rule.port)")
                    }
                }
                IconButton(symbol: "doc.on.doc", label: t("複製位址"), tint: .pdAccent) {
                    model.copyToPhone("127.0.0.1:\(rule.localPort)")
                }
                IconButton(symbol: "trash", label: t("刪除手機埠 {port} 的規則", ["port": rule.localPort])) {
                    change { rules in rules.removeAll { $0.id == rule.id } }
                }
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, 6)
        .padding(.top, 12)
        .paper(lift: 0.6)
    }

    private func change(_ edit: (inout [TunnelRule]) -> Void) {
        var rules = tunnel.rules
        edit(&rules)
        model.session.tunnel.setRules(rules)
    }

    private func status(_ rule: TunnelRule) -> (text: String, bad: Bool) {
        guard rule.on else { return (t("已關閉"), false) }
        guard model.state.permissions.tunnel else { return (t("遠端電腦沒有開放 TCP 通道"), true) }
        switch tunnel.states[rule.id] ?? .off {
        case .inUse: return (t("手機的埠 {port} 正被其他程式使用", ["port": rule.localPort]), true)
        case .failed: return (t("無法使用手機的埠 {port}", ["port": rule.localPort]), true)
        case .off: return (t("等待連線"), false)
        case .on:
            if let open = tunnel.open[rule.id], open > 0 { return (t("使用中，{n} 條連線", ["n": open]), false) }
            if let problem = tunnel.problems[rule.id].flatMap(Self.text) { return (problem, true) }
            return (t("可以使用"), false)
        }
    }

    private static func text(_ code: TunnelCloseCode) -> String? {
        switch code {
        case .refused: return t("對方沒有回應（PD-521）")
        case .unreachable: return t("遠端電腦找不到這個主機")
        case .timeout: return t("連不到這個主機（逾時）")
        case .denied: return t("遠端電腦不允許")
        case .busy: return t("同時開啟的連線太多")
        case .error: return t("上一條連線中途斷開")
        case .done: return nil
        }
    }

    // MARK: New ones

    private var form: some View {
        VStack(alignment: .leading, spacing: 14) {
            SheetTitle(t("新增規則"))
                .padding(.top, 6)
            HStack(spacing: 12) {
                Button(t("遠端桌面 3389")) { add(13389, "localhost", 3389) }
                    .buttonStyle(PaperButtonStyle(kind: .plain))
                Button(t("網站 80")) { add(8080, "localhost", 80) }
                    .buttonStyle(PaperButtonStyle(kind: .plain))
            }
            HStack(alignment: .top, spacing: 12) {
                field(t("手機的埠"), $localPort, .numberPad)
                field(t("遠端的埠"), $port, .numberPad)
            }
            field(t("遠端主機"), $host, .URL)
            if !error.isEmpty {
                Text(error)
                    .font(.footnote.weight(.semibold))
                    .foregroundColor(.pdDanger)
            }
            Button(t("加入")) { add(Int(localPort), host.trimmingCharacters(in: .whitespaces), Int(port)) }
                .buttonStyle(PaperButtonStyle(kind: .go))
                .accessibilityIdentifier("rule-add")
        }
    }

    private func field(_ title: String, _ text: Binding<String>, _ keyboard: UIKeyboardType) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .accessibilityHidden(true)
            TextField("", text: text)
                .keyboardType(keyboard)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .fieldBox()
                .accessibilityLabel(title)
        }
    }

    private func add(_ localPort: Int?, _ host: String, _ port: Int?) {
        guard let localPort, TunnelRule.localPorts.contains(localPort) else { return refuse(t("手機的埠是 1024 到 65535 的數字。")) }
        guard let port, TunnelRule.ports.contains(port) else { return refuse(t("遠端的埠是 1 到 65535 的數字。")) }
        guard TunnelRule.isHost(host) else { return refuse(t("主機不正確（PD-528）")) }
        guard !tunnel.rules.contains(where: { $0.localPort == localPort }) else { return refuse(t("手機的埠 {port} 已經有規則了。", ["port": localPort])) }
        change { $0.append(TunnelRule(localPort: localPort, host: host, port: port)) }
        error = ""
        self.localPort = ""
        self.host = "localhost"
        self.port = ""
    }

    private func refuse(_ reason: String) {
        error = reason
        UIAccessibility.post(notification: .announcement, argument: reason)
    }
}
