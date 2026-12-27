import JRYDeskCore
import UIKit

/// Keys that the iOS keyboard lacks, shown above it.
final class KeyRowView: UIView {
    private struct Key {
        let code: String
        let label: String
        var spoken: String?
        var repeats = false
    }

    private static let leading = [Key(code: "Escape", label: "Esc"), Key(code: "Tab", label: "Tab")]
    private static var trailing: [Key] { [
        Key(code: "ArrowLeft", label: "←", spoken: t("左"), repeats: true),
        Key(code: "ArrowUp", label: "↑", spoken: t("上"), repeats: true),
        Key(code: "ArrowDown", label: "↓", spoken: t("下"), repeats: true),
        Key(code: "ArrowRight", label: "→", spoken: t("右"), repeats: true),
        Key(code: "Delete", label: "Del", repeats: true),
        Key(code: "Home", label: "Home"),
        Key(code: "End", label: "End"),
        Key(code: "PageUp", label: "PgUp", repeats: true),
        Key(code: "PageDown", label: "PgDn", repeats: true),
    ] + (1...12).map { Key(code: "F\($0)", label: "F\($0)") } }
    private static let modifiers: [(Modifier, String)] = [
        (.control, "Ctrl"), (.alt, "Alt"), (.shift, "Shift"), (.meta, "Win"),
    ]

    var onPress: ((String) -> Void)?
    var onHide: (() -> Void)?

    private let sticky: StickyModifiers
    private let haptic = UIImpactFeedbackGenerator(style: .medium)
    private var modifierButtons: [(modifier: Modifier, button: UIButton)] = []
    private let repeater = DelayedCall()
    private var repeated = false

    init(sticky: StickyModifiers) {
        self.sticky = sticky
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 54))
        backgroundColor = Palette.stageSurface
        // With a zero intrinsic height, the constraints below decide, and the safe area is added to them.
        autoresizingMask = .flexibleHeight
        accessibilityIdentifier = "key-row"
        build()
        refresh()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override var intrinsicContentSize: CGSize { .zero }

    /// The state of the sticky modifiers changed.
    func refresh() {
        for (modifier, button) in modifierButtons {
            let state = sticky.state(modifier)
            let on = state != .off
            button.configuration?.baseBackgroundColor = on ? Palette.stageSun : Palette.stageKey
            button.configuration?.baseForegroundColor = on ? Palette.onSun : Palette.stageInk
            button.configuration?.background.strokeColor = state == .locked ? Palette.stageInk : .clear
            button.configuration?.background.strokeWidth = state == .locked ? 3 : 0
            button.accessibilityTraits = on ? [.button, .selected] : .button
            switch state {
            case .off: button.accessibilityValue = nil
            case .once: button.accessibilityValue = t("下一個鍵生效")
            case .locked: button.accessibilityValue = t("已鎖定")
            }
        }
    }

    private func build() {
        let row = UIStackView()
        row.spacing = 5
        row.translatesAutoresizingMaskIntoConstraints = false
        for key in Self.leading { row.addArrangedSubview(button(for: key)) }
        for (modifier, label) in Self.modifiers {
            let button = makeButton(label)
            button.addAction(UIAction { [weak self] _ in self?.tapModifier(modifier) }, for: .touchUpInside)
            modifierButtons.append((modifier, button))
            row.addArrangedSubview(button)
        }
        for key in Self.trailing { row.addArrangedSubview(button(for: key)) }

        let scroll = KeyScrollView()
        scroll.showsHorizontalScrollIndicator = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(row)
        addSubview(scroll)

        let hide = makeButton("")
        hide.configuration?.image = UIImage(systemName: "keyboard.chevron.compact.down")
        hide.configuration?.baseBackgroundColor = .clear
        hide.accessibilityLabel = t("收起鍵盤")
        hide.accessibilityIdentifier = "hide-keyboard"
        hide.translatesAutoresizingMaskIntoConstraints = false
        hide.addAction(UIAction { [weak self] _ in self?.onHide?() }, for: .touchUpInside)
        addSubview(hide)

        let safe = safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: topAnchor),
            scroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: hide.leadingAnchor, constant: -4),
            scroll.heightAnchor.constraint(equalToConstant: 54),
            scroll.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            row.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 5),
            row.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -5),
            row.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 6),
            row.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -6),
            row.heightAnchor.constraint(equalToConstant: 44),
            hide.centerYAnchor.constraint(equalTo: scroll.centerYAnchor),
            hide.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -6),
            hide.widthAnchor.constraint(equalToConstant: 48),
            hide.heightAnchor.constraint(equalToConstant: 44),
        ])
    }

    private func makeButton(_ label: String) -> UIButton {
        var configuration = UIButton.Configuration.filled()
        configuration.title = label.isEmpty ? nil : label
        configuration.baseBackgroundColor = Palette.stageKey
        configuration.baseForegroundColor = Palette.stageInk
        configuration.background.cornerRadius = 10
        configuration.cornerStyle = .fixed
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 9, bottom: 0, trailing: 9)
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var outgoing = incoming
            outgoing.font = UIFont.systemFont(ofSize: 15, weight: .medium)
            return outgoing
        }
        let button = UIButton(configuration: configuration)
        button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        return button
    }

    private func button(for key: Key) -> UIButton {
        let button = makeButton(key.label)
        button.accessibilityLabel = key.spoken ?? key.label
        let code = key.code
        // Pressed on touch-up, because the row scrolls.
        button.addAction(UIAction { [weak self] _ in self?.released(code) }, for: .touchUpInside)
        button.addAction(UIAction { [weak self] _ in self?.repeater.cancel() }, for: [.touchUpOutside, .touchCancel, .touchDragExit])
        let repeats = key.repeats
        button.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.repeated = false
            if repeats { self.scheduleRepeat(code, afterMs: 400) }
        }, for: .touchDown)
        return button
    }

    private func released(_ code: String) {
        repeater.cancel()
        if !repeated { onPress?(code) }
        repeated = false
    }

    private func scheduleRepeat(_ code: String, afterMs ms: Double) {
        repeater.schedule(afterMs: ms) { [weak self] in
            // The row can disappear under the finger.
            guard let self, self.window != nil else { return }
            self.repeated = true
            self.onPress?(code)
            self.scheduleRepeat(code, afterMs: 60)
        }
    }

    private func tapModifier(_ modifier: Modifier) {
        sticky.tap(modifier, t: uptimeMs())
        if sticky.state(modifier) == .locked {
            haptic.impactOccurred()
        }
    }
}

/// Lets a swipe that starts on a key scroll the row.
private final class KeyScrollView: UIScrollView {
    override func touchesShouldCancel(in view: UIView) -> Bool {
        true
    }
}
