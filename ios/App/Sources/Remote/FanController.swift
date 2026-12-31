import JRYDeskCore
import UIKit

/// The floating button, the swipe from the edge, and the fan menu that both of them open.
@MainActor
final class FanController: NSObject {
    let button = BallButton()
    var contents: () -> [FanMenu.Content] = { [] }
    var canOpen: () -> Bool = { true }
    var onOpen: (() -> Void)?
    var onClose: (() -> Void)?
    var onPick: ((FanMenu.Item) -> Void)?
    var onTwig: ((FanMenu.Item, Int) -> Void)?
    var onMore: (() -> Void)?

    private weak var view: UIView?
    private(set) var menu: FanMenu?
    private var swipes: [UIGestureRecognizer] = []
    /// The finger that opened the fan is still down, on its way to a leaf.
    private var drag: FanDrag?
    private let resting = DelayedCall()
    private let closing = DelayedCall()
    private let haptic = UISelectionFeedbackGenerator()

    /// While something else needs the whole picture, there is no button, and the edges are nothing special.
    var isEnabled = true {
        didSet {
            if !isEnabled { close() }
            showButton()
            for swipe in swipes { swipe.isEnabled = isEnabled }
        }
    }

    /// Without it, the button is only there while the fan is open, or for VoiceOver, which cannot swipe in from an edge.
    var hasBall = true { didSet { showButton() } }

    private func showButton() {
        button.isHidden = !isEnabled || !(hasBall || menu != nil || UIAccessibility.isVoiceOverRunning)
    }

    /// Puts the button on top of what `view` holds so far.
    func attach(to view: UIView) {
        self.view = view
        view.addSubview(button)
        button.onOpen = { [weak self] in self?.open(right: nil, y: nil) }
        button.onDrag = { [weak self] press in self?.follow(press) }
        button.onMore = { [weak self] in
            self?.close()
            self?.onMore?()
        }
        for edge in [UIRectEdge.left, .right] {
            let swipe = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(swiped(_:)))
            swipe.edges = edge
            swipe.maximumNumberOfTouches = 1
            // A touch at the edge waits here until it is clear that it is no swipe, so none of it reaches the computer.
            swipe.delaysTouchesBegan = true
            view.addGestureRecognizer(swipe)
            swipes.append(swipe)
        }
    }

    @objc private func swiped(_ swipe: UIScreenEdgePanGestureRecognizer) {
        if swipe.state == .began, let view { open(right: swipe.edges == .right, y: swipe.location(in: view).y) }
        follow(swipe)
    }

    /// Leads the finger over the leaves. Letting go picks the one below it; without one, the fan stays open.
    private func follow(_ gesture: UIGestureRecognizer) {
        guard let menu, let view else { return }
        let finger = gesture.location(in: view), now = CACurrentMediaTime() * 1000
        switch gesture.state {
        case .began:
            closing.cancel()
            drag = FanDrag(menu.layout, x: finger.x, y: finger.y, at: now, branches: menu.branches)
            haptic.prepare()
            resting.schedule(afterMs: FanDrag.flickMs) { [weak self] in
                self?.drag?.tick(CACurrentMediaTime() * 1000)
                self?.showHot()
            }
        case .changed:
            drag?.move(x: finger.x, y: finger.y, at: now)
            showHot()
        case .ended:
            let leaf = drag?.pick(now), tip = drag?.tip
            letGo()
            guard let leaf else { return }
            if let tip { return menu.pickTwig(tip) }
            // Its twigs are out, and wait for a tap.
            if menu.grown == leaf { return }
            menu.pick(leaf)
            // Everything in one movement: the fan does not wait for another tap, unless there is a question.
            if self.menu === menu, !menu.isAsking { closing.schedule(afterMs: 700) { [weak self] in self?.close() } }
        default:
            letGo()
        }
    }

    private func showHot() {
        guard let menu, menu.hot != drag?.hot || menu.tip != drag?.tip else { return }
        menu.hot = drag?.hot
        menu.grow(drag?.grown)
        menu.tip = drag?.tip
        if menu.hot != nil {
            haptic.selectionChanged()
            haptic.prepare()
        }
    }

    private func letGo() {
        resting.cancel()
        drag = nil
        menu?.hot = nil
        menu?.tip = nil
    }

    /// Without a side, it opens where the button is.
    func open(right: Bool?, y: CGFloat?) {
        guard menu == nil, let view, canOpen() else { return }
        onOpen?()
        let area = button.area
        let right = right ?? button.isRight
        let inset = 7 + BallButton.side / 2
        let list = contents()
        let layout = FanLayout(
            count: list.count,
            x: Double(right ? area.maxX - inset : area.minX + inset),
            y: Double(y ?? button.center.y),
            right: right,
            area: (x: Double(area.minX), y: Double(area.minY), width: Double(area.width), height: Double(area.height))
        )
        let menu = FanMenu(frame: view.bounds, contents: list, layout: layout, right: right)
        menu.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        menu.onPick = { [weak self] item in self?.onPick?(item) }
        menu.onTwig = { [weak self] item, index in self?.onTwig?(item, index) }
        menu.onClose = { [weak self] in self?.close() }
        view.insertSubview(menu, belowSubview: button)
        self.menu = menu
        showButton()
        button.open(at: CGPoint(x: layout.origin.x, y: layout.origin.y))
        menu.unfold()
    }

    func close() {
        guard let menu else { return }
        letGo()
        closing.cancel()
        self.menu = nil
        menu.close()
        button.close()
        showButton()
        onClose?()
    }
}
