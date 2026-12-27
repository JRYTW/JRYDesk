import JRYDeskCore
import UIKit

/// Invisible text view that receives the iOS keyboard, input methods included, and turns it into key operations.
final class KeyField: UITextView, UITextViewDelegate {
    var onOps: (([KeyOp]) -> Void)?
    var onFocus: ((Bool) -> Void)?
    /// Keys of a hardware keyboard that are sent as keys. Returns those that are left to the text system.
    var onPresses: ((Set<UIPress>, Bool) -> Set<UIPress>)?

    private let buffer = KeyboardBuffer()
    private var checkPending = false

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 2, height: 32), textContainer: nil)
        alpha = 0.01
        backgroundColor = .clear
        textColor = .clear
        tintColor = .clear
        isScrollEnabled = false
        isAccessibilityElement = false
        autocorrectionType = .no
        spellCheckingType = .no
        autocapitalizationType = .none
        smartQuotesType = .no
        smartDashesType = .no
        smartInsertDeleteType = .no
        if #available(iOS 17.0, *) {
            inlinePredictionType = .no
        }
        keyboardAppearance = .dark
        delegate = self
        write(buffer.clear())
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    /// True while an input method is composing.
    var isComposing: Bool {
        markedTextRange != nil
    }

    func empty() {
        write(buffer.clear())
    }

    private func write(_ value: String) {
        text = value
        selectedRange = NSRange(location: (value as NSString).length, length: 0)
    }

    // MARK: Text

    func textViewDidChange(_ textView: UITextView) {
        // An input method may commit in several steps (unmark, delete, insert). Looking once they are all done sends
        // the result a single time.
        guard !checkPending else { return }
        checkPending = true
        onMain { [weak self] in
            self?.look()
        }
    }

    private func look() {
        guard checkPending else { return }
        checkPending = false
        check()
    }

    private func check() {
        if isComposing {
            if !buffer.composing { buffer.compositionStart() }
            return
        }
        if buffer.composing {
            send(buffer.compositionEnd(text))
            onMain { [weak self] in
                guard let self, !self.isComposing, let reset = self.buffer.trim() else { return }
                self.write(reset)
            }
            return
        }
        let result = buffer.input(text)
        send(result.ops)
        if let reset = result.reset {
            write(reset)
        }
    }

    private func send(_ ops: [KeyOp]) {
        if !ops.isEmpty { onOps?(ops) }
    }

    override func deleteBackward() {
        // Nothing typed is left in here, so the key is meant for the computer alone.
        if !isComposing, !checkPending, text == KeyboardBuffer.sentinel {
            send([.press("Backspace")])
            return
        }
        super.deleteBackward()
    }

    // MARK: Focus

    override func becomeFirstResponder() -> Bool {
        let became = super.becomeFirstResponder()
        if became { onFocus?(true) }
        return became
    }

    override func resignFirstResponder() -> Bool {
        let was = isFirstResponder
        let resigned = super.resignFirstResponder()
        if was, resigned {
            empty()
            onFocus?(false)
        }
        return resigned
    }

    // Copy, paste and undo belong to the computer, not to this field.
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        false
    }

    override var editingInteractionConfiguration: UIEditingInteractionConfiguration {
        .none
    }

    // MARK: Hardware keyboard

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        // A key that is sent as a key must not overtake the text before it.
        if !isComposing { look() }
        let rest = onPresses?(presses, true) ?? presses
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = onPresses?(presses, false) ?? presses
        if !rest.isEmpty { super.pressesEnded(rest, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = onPresses?(presses, false) ?? presses
        if !rest.isEmpty { super.pressesCancelled(rest, with: event) }
    }
}
