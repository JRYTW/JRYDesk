import Combine
import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var model: AppModel?
    private var root: RootViewController?
    private var cover: UIView?
    private var skin: AnyCancellable?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene, let app = UIApplication.shared.delegate as? AppDelegate else { return }
        let model = app.model
        let root = RootViewController(model: model)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = root
        Skin.shared.measure()
        dress(window)
        window.makeKeyAndVisible()
        // The published value comes before it is stored; a turn later everything can be asked.
        skin = Skin.shared.objectWillChange
            .receive(on: DispatchQueue.main)
            .sink { [weak self, weak window] _ in
                if let window { self?.dress(window) }
            }
        model.screens.root = root
        model.signInSheet.root = root
        self.model = model
        self.root = root
        self.window = window
    }

    /// What SwiftUI does not take from the look: the parts of the system, and everything in UIKit.
    private func dress(_ window: UIWindow) {
        let skin = Skin.shared
        window.tintColor = Palette.accent
        window.rootViewController?.viewIfLoaded?.backgroundColor = Palette.background
        window.overrideUserInterfaceStyle = skin.style
        #if DEBUG
        if DemoScreen.requested != nil {
            window.overrideUserInterfaceStyle = UserDefaults.standard.bool(forKey: "demoDark") ? .dark : .light
        }
        #endif
        if #available(iOS 17.0, *) {
            window.traitOverrides.preferredContentSizeCategory = skin.category
        }
    }

    func sceneWillResignActive(_ scene: UIScene) {
        guard let model, model.showsRemote else { return }
        root?.releaseInput()
        showCover()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        cover?.removeFromSuperview()
        cover = nil
        model?.links.audio.appDidBecomeActive()
        root?.becameActive()
        model?.setActive(true)
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        model?.enterBackground()
        root?.pausePicture(true)
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        root?.pausePicture(false)
        model?.enterForeground()
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        root?.shutDown()
        skin = nil
        root = nil
        window = nil
    }

    /// On the window rather than on the root view, so that it is above an open sheet too.
    private func showCover() {
        guard cover == nil, let window else { return }
        let view = UIView(frame: window.bounds)
        view.backgroundColor = Palette.background
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.accessibilityIdentifier = "privacy-cover"
        let logo = LogoUIView(size: 84, ink: Palette.ink)
        logo.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        logo.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin]
        view.addSubview(logo)
        window.addSubview(view)
        cover = view
    }
}
