import Combine
import JRYDeskCore
import SwiftUI
import UIKit

/// Swaps between the SwiftUI screens and the remote screen. The remote screen is a direct child, so that iOS asks it
/// about the status bar, the home indicator and the system gestures.
final class RootViewController: UIViewController {
    private let model: AppModel
    private let flow: FlowController
    private var remote: RemoteViewController?
    private var subscription: AnyCancellable?

    init(model: AppModel) {
        self.model = model
        flow = FlowController(rootView: FlowView(model: model))
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        show(model.state.phase)
        // @Published reports before the value is stored. A turn later, the remote screen starts with the new state.
        subscription = model.$state
            .map(\.phase)
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] phase in self?.show(phase) }
    }

    func releaseInput() {
        remote?.releaseInput()
    }

    /// Nothing may be drawn in the background, while the connection lives on there for a moment.
    func pausePicture(_ paused: Bool) {
        remote?.pausePicture(paused)
    }

    func becameActive() {
        remote?.takeFocus()
    }

    /// The scene is gone. The session itself goes on.
    func shutDown() {
        subscription = nil
        remote?.shutDown()
    }

    private func show(_ phase: Phase) {
        // Without this a long look at the remote screen ends with a locked phone.
        UIApplication.shared.isIdleTimerDisabled = phase == .connected || phase == .reconnecting
        let wantsRemote = phase == .connected || phase == .reconnecting
        if wantsRemote {
            guard remote == nil else { return }
            closeSheets()
            let next = RemoteViewController(model: model)
            remove(flow)
            add(next)
            remote = next
        } else {
            guard remote != nil || flow.parent == nil else { return }
            closeSheets()
            if let old = remote {
                old.shutDown()
                remove(old)
                remote = nil
            }
            add(flow)
        }
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
    }

    private func closeSheets() {
        if presentedViewController != nil {
            dismiss(animated: false)
        }
    }

    private func add(_ child: UIViewController) {
        addChild(child)
        child.view.frame = view.bounds
        child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(child.view)
        child.didMove(toParent: self)
    }

    private func remove(_ child: UIViewController) {
        guard child.parent != nil else { return }
        child.willMove(toParent: nil)
        child.view.removeFromSuperview()
        child.removeFromParent()
    }

    override var childForStatusBarHidden: UIViewController? { remote ?? flow }
    override var childForStatusBarStyle: UIViewController? { remote ?? flow }
    override var childForHomeIndicatorAutoHidden: UIViewController? { remote ?? flow }
    override var childForScreenEdgesDeferringSystemGestures: UIViewController? { remote ?? flow }
}
