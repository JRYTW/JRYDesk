import AuthenticationServices
import UIKit

/// The browser of the system, for signing in: the app sees neither the password nor the cookies.
@MainActor
final class SignInSheet: NSObject {
    /// Whose window it is shown above.
    weak var root: UIViewController?
    private var session: ASWebAuthenticationSession?

    /// `done` gets the address that the page ended with; or nil, and whether that was a failure.
    func open(_ url: URL, scheme: String, _ done: @escaping @MainActor (URL?, Bool) -> Void) {
        session?.cancel()
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { answer, error in
            let changedMind = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
            onMain { done(answer, answer == nil && !changedMind) }
        }
        session.presentationContextProvider = self
        self.session = session
        if !session.start() { done(nil, true) }
    }
}

extension SignInSheet: ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        root?.viewIfLoaded?.window ?? ASPresentationAnchor()
    }
}
