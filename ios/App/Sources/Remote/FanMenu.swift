import JRYDeskCore
import UIKit

/// Five paper leaves around the floating button, opening away from the side it is at. Covers the whole screen, so no touch
/// reaches the picture while it is open.
final class FanMenu: UIView {
    enum Item: Hashable { case keyboard, mode, display, quality, actions, disconnect, clipboard, notifications }

    struct Content {
        var item: Item
        var symbol: String
        var title: String
        /// A second line: the current choice.
        var note: String?
        /// What a finger can go on to from this leaf; a tap shows them first.
        var twigs: [Twig] = []
    }

    struct Twig {
        var label: String
        var name: String
        var isOn: Bool
    }

    var onPick: ((Item) -> Void)?
    var onTwig: ((Item, Int) -> Void)?
    var onClose: (() -> Void)?

    let layout: FanLayout
    /// The leaf that a finger is on which came from the edge or the palm. It comes forward, and the others step back.
    var hot: Int? {
        didSet {
            guard hot != oldValue else { return }
            for leaf in leaves { leaf.stand(leaf.index == hot ? .forward : hot == nil ? .usual : .back) }
        }
    }

    /// The leaf whose twigs are out, and the one of them that a finger is on.
    private(set) var grown: Int?
    var tip: Int? {
        didSet {
            guard tip != oldValue else { return }
            for (i, twig) in twigs.enumerated() { twig.isHot = i == tip }
        }
    }

    private let contents: [Content]
    private let right: Bool
    private var twigs: [TwigView] = []
    private var leaves: [LeafView] = []
    private let confirming = DelayedCall()

    init(frame: CGRect, contents: [Content], layout: FanLayout, right: Bool) {
        self.layout = layout
        self.contents = contents
        self.right = right
        super.init(frame: frame)
        backgroundColor = Palette.shade.withAlphaComponent(0.42)
        accessibilityIdentifier = "fan"
        leaves = contents.enumerated().map { index, content in
            let leaf = LeafView(content: content, index: index, place: layout.leaves[index], layout: layout)
            leaf.addAction(UIAction { [weak self] _ in self?.picked(content.item) }, for: .touchUpInside)
            return leaf
        }
        // The middle one on top, like the fronds of a palm.
        for leaf in leaves.sorted(by: { abs($0.index - leaves.count / 2) > abs($1.index - leaves.count / 2) }) {
            addSubview(leaf)
        }
        accessibilityElements = leaves
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    /// One after the other, and all of them within 350 ms.
    func unfold() {
        guard !Skin.isCalm else {
            UIAccessibility.post(notification: .screenChanged, argument: leaves.first)
            return
        }
        alpha = 0
        UIView.animate(withDuration: 0.15, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) { self.alpha = 1 }
        for leaf in leaves {
            leaf.fold()
            UIView.animate(
                withDuration: 0.23,
                delay: Double(leaf.index) * 0.03,
                usingSpringWithDamping: 0.68,
                initialSpringVelocity: 0.5,
                options: [.allowUserInteraction],
                animations: { leaf.unfold() }
            )
        }
        UIAccessibility.post(notification: .screenChanged, argument: leaves.first)
    }

    func close() {
        confirming.cancel()
        isUserInteractionEnabled = false
        guard !Skin.isCalm else {
            removeFromSuperview()
            return
        }
        UIView.animate(withDuration: 0.16, delay: 0, options: [.curveEaseOut], animations: {
            self.alpha = 0
            for leaf in self.leaves { leaf.fold() }
        }, completion: { _ in
            self.removeFromSuperview()
        })
    }

    func setNote(_ note: String, for item: Item) {
        leaves.first { $0.item == item }?.turn(to: nil, note: note, warning: false)
    }

    /// Disconnecting takes a second tap within three seconds.
    func askAgain() {
        guard let leaf = leaves.first(where: { $0.item == .disconnect }) else { return }
        leaf.turn(to: t("確定中斷？"), note: nil, warning: true)
        UIAccessibility.post(notification: .announcement, argument: t("再點一下就會中斷連線"))
        confirming.schedule(afterMs: 3000) { [weak self, weak leaf] in
            self?.isAsking = false
            leaf?.turn(to: t("中斷連線"), note: nil, warning: false)
        }
    }

    private(set) var isAsking = false

    func pick(_ index: Int) {
        if leaves.indices.contains(index) { picked(leaves[index].item) }
    }

    /// Where the twigs of each leaf that has some will be.
    var branches: [Int: [PaperPoint]] {
        Dictionary(uniqueKeysWithValues: contents.enumerated().compactMap { i, content in
            content.twigs.isEmpty ? nil : (i, layout.twigs(content.twigs.count, on: i, right: right))
        })
    }

    func grow(_ index: Int?) {
        guard index != grown else { return }
        grown = index
        tip = nil
        for twig in twigs { twig.removeFromSuperview() }
        twigs = []
        if let index, let places = branches[index] {
            let content = contents[index]
            twigs = zip(content.twigs, places).enumerated().map { i, pair in
                let view = TwigView(pair.0, at: CGPoint(x: pair.1.x, y: pair.1.y))
                view.addAction(UIAction { [weak self] _ in self?.pickTwig(i) }, for: .touchUpInside)
                addSubview(view)
                view.appear(after: Double(i) * 0.018)
                return view
            }
        }
        accessibilityElements = leaves as [UIView] + twigs
        if let first = twigs.first { UIAccessibility.post(notification: .layoutChanged, argument: first) }
    }

    func pickTwig(_ index: Int) {
        if let grown, !contents[grown].twigs[index].isOn { onTwig?(contents[grown].item, index) }
    }

    private func picked(_ item: Item) {
        if let i = contents.firstIndex(where: { $0.item == item }), !contents[i].twigs.isEmpty, grown != i { return grow(i) }
        if item == .disconnect, !isAsking {
            isAsking = true
            askAgain()
            return
        }
        onPick?(item)
    }

    #if DEBUG
    func showQuestion() {
        picked(.disconnect)
        confirming.cancel()
    }
    #endif

    // MARK: Outside

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        onClose?()
    }

    override func accessibilityPerformEscape() -> Bool {
        onClose?()
        return true
    }
}

/// One of the numbers beyond the tip of a leaf.
private final class TwigView: UIControl {
    private let shape: CAShapeLayer
    private let label = UILabel()
    private let isOn: Bool
    var isHot = false { didSet { if isHot != oldValue { paint() } } }

    init(_ twig: FanMenu.Twig, at place: CGPoint) {
        let side = CGFloat(FanLayout.twigSide)
        let box = CGRect(x: 0, y: 0, width: side, height: side)
        isOn = twig.isOn
        shape = CAShapeLayer.paper(CGPath(ellipseIn: box, transform: nil), fill: .clear, lift: 1.5)
        super.init(frame: box)
        center = place
        layer.addSublayer(shape)
        label.text = twig.label
        label.font = .systemFont(ofSize: 18, weight: .heavy)
        label.textAlignment = .center
        label.frame = box
        addSubview(label)
        paint()
        isAccessibilityElement = true
        accessibilityTraits = isOn ? [.button, .selected, .notEnabled] : .button
        accessibilityLabel = twig.name
        accessibilityIdentifier = "twig-\(twig.label)"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override var isHighlighted: Bool { didSet { paint() } }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        paint()
    }

    func appear(after delay: Double) {
        guard !Skin.isCalm else { return }
        alpha = 0
        transform = CGAffineTransform(scaleX: 0.5, y: 0.5)
        UIView.animate(withDuration: 0.16, delay: delay, options: [.curveEaseOut, .allowUserInteraction]) {
            self.alpha = 1
            self.transform = .identity
        }
    }

    private func paint() {
        let hot = !isOn && (isHot || isHighlighted)
        let fill = hot ? Palette.stageSun : isOn ? Palette.accent : Palette.surface
        shape.fillColor = fill.resolvedColor(with: traitCollection).cgColor
        label.textColor = hot ? .black : isOn ? Palette.onAccent : Palette.ink
        if alpha == 1 { transform = hot ? CGAffineTransform(scaleX: 1.2, y: 1.2) : .identity }
    }
}

/// One leaf. Its base is at the palm; the words on it stay upright.
private final class LeafView: UIControl {
    let item: FanMenu.Item
    let index: Int

    private let angle: CGFloat
    private let shape: CAShapeLayer
    private var warning = false
    private let outline: CGPath
    private let icon = UIImageView()
    private let title = UILabel()
    private let note = UILabel()
    private let words = UIStackView()

    init(content: FanMenu.Content, index: Int, place: FanLayout.Leaf, layout: FanLayout) {
        item = content.item
        self.index = index
        angle = CGFloat(place.angle)
        let size = CGSize(width: layout.width, height: layout.length)
        outline = PaperPath.leaf(length: layout.length, width: layout.width).cgPath(offset: CGPoint(x: size.width / 2, y: size.height))
        shape = CAShapeLayer.paper(outline, fill: .clear, lift: 1.5)
        super.init(frame: CGRect(origin: .zero, size: size))
        layer.anchorPoint = CGPoint(x: 0.5, y: 1)
        center = CGPoint(x: layout.origin.x, y: layout.origin.y)
        layer.addSublayer(shape)

        let scale = CGFloat(layout.length / FanLayout.leafLength)
        icon.image = UIImage(systemName: content.symbol)
        icon.contentMode = .scaleAspectFit
        icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 20 * scale, weight: .semibold)
        title.text = content.title
        title.font = .systemFont(ofSize: max(11, 13.5 * scale), weight: .bold)
        note.text = content.note
        note.font = .systemFont(ofSize: max(10, 11 * scale), weight: .semibold)
        note.isHidden = content.note == nil
        words.axis = .vertical
        words.alignment = .center
        words.spacing = 1
        words.isUserInteractionEnabled = false
        for view in [icon, title, note] as [UIView] { words.addArrangedSubview(view) }
        addSubview(words)
        paint()
        placeWords()
        // The base of the leaf stays where the palm is, whatever it is turned by.
        transform = CGAffineTransform(rotationAngle: angle)

        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityIdentifier = "leaf-\(item)"
        speak()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override var isHighlighted: Bool {
        didSet { shape.opacity = isHighlighted ? 0.82 : 1 }
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        outline.contains(point)
    }

    func fold() {
        transform = CGAffineTransform(rotationAngle: angle * 0.8).scaledBy(x: 0.12, y: 0.12)
    }

    func unfold() {
        transform = CGAffineTransform(rotationAngle: angle)
    }

    enum Standing { case usual, forward, back }

    func stand(_ standing: Standing) {
        let size: CGFloat = standing == .forward ? 1.13 : 1
        let change = {
            self.transform = CGAffineTransform(rotationAngle: self.angle).scaledBy(x: size, y: size)
            self.alpha = standing == .back ? 0.55 : 1
        }
        guard !Skin.isCalm else { return change() }
        UIView.animate(withDuration: 0.11, delay: 0, options: [.curveEaseOut, .allowUserInteraction, .beginFromCurrentState], animations: change)
    }

    /// Turns the leaf over to its other side.
    func turn(to title: String?, note: String?, warning: Bool) {
        let change = {
            if let title { self.title.text = title }
            self.note.text = note
            self.note.isHidden = note == nil
            self.warning = warning
            self.paint()
            self.placeWords()
            self.speak()
        }
        guard !Skin.isCalm, window != nil else { return change() }
        UIView.transition(with: self, duration: 0.28, options: [.transitionFlipFromLeft, .allowUserInteraction], animations: change)
    }

    private func placeWords() {
        let size = words.systemLayoutSizeFitting(CGSize(width: bounds.width - 4, height: 80))
        words.bounds = CGRect(x: 0, y: 0, width: min(size.width, bounds.width - 2), height: size.height)
        words.center = CGPoint(x: bounds.midX, y: bounds.height * (1 - FanLayout.labelAt))
        words.transform = CGAffineTransform(rotationAngle: -angle)
    }

    /// Only in a window it is known whether that is dark.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        paint()
    }

    private func paint() {
        func fixed(_ color: UIColor) -> CGColor { color.resolvedColor(with: traitCollection).cgColor }
        if item == .disconnect {
            shape.fillColor = warning ? Palette.rgb(0xB3301F).cgColor : fixed(Palette.dangerBackground)
            for label in [title, note] { label.textColor = warning ? .white : Palette.danger }
            icon.tintColor = title.textColor
        } else {
            shape.fillColor = fixed(index % 2 == 0 ? Palette.surface : Palette.raise)
            for label in [title, note] { label.textColor = Palette.ink }
            icon.tintColor = Palette.accent
        }
        shape.strokeColor = fixed(Palette.line)
        shape.lineWidth = 1
    }

    private func speak() {
        accessibilityLabel = title.text
        accessibilityValue = note.text
    }
}
