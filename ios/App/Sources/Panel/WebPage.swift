import JRYDeskCore
import SwiftUI
import UIKit
import WebKit

/// A web page behind a tunnel.
struct LocalPage: Identifiable {
    var port: Int
    var secure: Bool
    /// Where it really comes from.
    var title: String

    var id: String { url.absoluteString }
    var url: URL { URL(string: (secure ? "https" : "http") + "://127.0.0.1:\(port)/")! }
}

/// A small browser: iOS pauses the connection soon after the user leaves for another one.
struct WebPage: View {
    let page: LocalPage
    let onClose: () -> Void
    @StateObject private var browser = Browser()

    var body: some View {
        NavigationStack {
            WebContent(view: browser.view)
                .ignoresSafeArea(edges: .bottom)
                .overlay {
                    if let error = browser.error {
                        VStack(spacing: 14) {
                            Text(t("無法打開這個網頁"))
                                .font(.headline)
                            Text(error)
                                .font(.callout)
                                .foregroundColor(.pdMuted)
                            Button(t("再試一次")) { browser.open(page) }
                                .buttonStyle(PaperButtonStyle(kind: .main, wide: false))
                        }
                        .multilineTextAlignment(.center)
                        .padding(24)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color.pdBackground)
                    }
                }
                .navigationTitle(page.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItemGroup(placement: .navigationBarLeading) {
                        Button { browser.view.goBack() } label: { Image(systemName: "chevron.left") }
                            .disabled(!browser.canGoBack)
                            .accessibilityLabel(t("上一頁"))
                        Button { browser.reload(page) } label: { Image(systemName: "arrow.clockwise") }
                            .accessibilityLabel(t("重新載入"))
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(t("完成"), action: onClose)
                            .font(.body.weight(.bold))
                            .accessibilityIdentifier("web-done")
                    }
                }
        }
        .skinned()
        .onAppear { browser.open(page) }
        .alert(browser.question?.text ?? "", isPresented: asking, presenting: browser.question) { question in
            Button(question.yes) { browser.answer(true) }
            if question.canRefuse {
                Button(t("取消"), role: .cancel) { browser.answer(false) }
            }
        }
    }

    private var asking: Binding<Bool> {
        Binding(get: { browser.question != nil }, set: { if !$0 { browser.answer(false) } })
    }
}

private struct WebContent: UIViewRepresentable {
    let view: WKWebView

    func makeUIView(context: Context) -> WKWebView { view }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// Is always given, once: WebKit ends the app when a question of a page is dropped without an answer, and the page is
/// closed from outside when the connection ends.
final class OneAnswer {
    private var take: ((Bool) -> Void)?

    init(_ take: @escaping (Bool) -> Void) {
        self.take = take
    }

    deinit {
        take?(false)
    }

    func give(_ yes: Bool) {
        let take = self.take
        self.take = nil
        take?(yes)
    }
}

/// Remembers nothing after it is closed: every rule is 127.0.0.1, so the pages of different computers would share cookies.
@MainActor
private final class Browser: NSObject, ObservableObject {
    struct Question {
        var text: String
        var yes: String
        var canRefuse: Bool
        var answer: OneAnswer
    }

    @Published private(set) var error: String?
    @Published private(set) var canGoBack = false
    @Published private(set) var question: Question?
    let view: WKWebView
    /// The user went on in spite of a certificate that nobody vouches for.
    private var trusts = false
    private var back: NSKeyValueObservation?

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        back = view.observe(\.canGoBack, options: .new) { [weak self] _, change in
            let can = change.newValue ?? false
            onMain { self?.canGoBack = can }
        }
    }

    func open(_ page: LocalPage) {
        error = nil
        view.load(URLRequest(url: page.url))
    }

    func reload(_ page: LocalPage) {
        error = nil
        if view.url == nil {
            open(page)
        } else {
            view.reload()
        }
    }

    func answer(_ yes: Bool) {
        let asked = question
        question = nil
        asked?.answer.give(yes)
    }

    /// One at a time; a page that asks meanwhile gets a no.
    private func ask(_ text: String, yes: String, canRefuse: Bool, _ answer: @escaping (Bool) -> Void) {
        guard question == nil else { return answer(false) }
        question = Question(text: text, yes: yes, canRefuse: canRefuse, answer: OneAnswer(answer))
    }

    private func show(_ failure: Error) {
        let failure = failure as NSError
        // A page that was left before it arrived, or one that turned out to be a download.
        if failure.code == NSURLErrorCancelled || failure.domain == WKErrorDomain || failure.domain == "WebKitErrorDomain" { return }
        error = failure.localizedDescription
    }
}

extension Browser: WKNavigationDelegate {
    // The selectors are spelled out, because Swift sees other methods in these as soon as an SDK annotates a handler differently.
    @objc(webView:decidePolicyForNavigationAction:decisionHandler:)
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // A page from the network of the computer must not open other apps.
        let scheme = action.request.url?.scheme?.lowercased() ?? ""
        decisionHandler(["http", "https", "about", "blob", "data"].contains(scheme) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        show(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        show(error)
    }

    @objc(webView:didReceiveAuthenticationChallenge:completionHandler:)
    func webView(
        _ webView: WKWebView,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, space.host == "127.0.0.1", let trust = space.serverTrust else {
            return completionHandler(.performDefaultHandling, nil)
        }
        // No certificate can name the end of a tunnel, so it is always the user who decides.
        if trusts { return completionHandler(.useCredential, URLCredential(trust: trust)) }
        ask(t("無法驗證憑證，要繼續嗎？"), yes: t("繼續"), canRefuse: true) { [weak self] yes in
            self?.trusts = yes
            completionHandler(yes ? .useCredential : .cancelAuthenticationChallenge, yes ? URLCredential(trust: trust) : nil)
        }
    }
}

extension Browser: WKUIDelegate {
    /// Links to a new window open here.
    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if action.request.url != nil { webView.load(action.request) }
        return nil
    }

    @objc(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:)
    func webView(
        _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
    ) {
        ask(String(message.prefix(500)), yes: t("好"), canRefuse: false) { _ in completionHandler() }
    }

    @objc(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:)
    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        ask(String(message.prefix(500)), yes: t("好"), canRefuse: true, completionHandler)
    }
}
