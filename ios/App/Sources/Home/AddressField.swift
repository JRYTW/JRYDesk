import JRYDeskCore
import SwiftUI
import UIKit

/// Large field for an ID, `ID@server` or a whole link. UIKit, because grouping the digits must not move the caret to
/// the end, and because the digit keyboard needs a way to letters and a return key.
struct AddressField: UIViewRepresentable {
    @Binding var text: String
    let onSubmit: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text, onSubmit: onSubmit)
    }

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.placeholder = t("遠端電腦的 ID")
        field.keyboardType = .numberPad
        field.returnKeyType = .go
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.clearButtonMode = .whileEditing
        field.textColor = Palette.ink
        field.tintColor = Palette.accent
        field.font = Self.font
        field.adjustsFontForContentSizeCategory = true
        field.adjustsFontSizeToFitWidth = true
        field.minimumFontSize = 15
        field.accessibilityLabel = t("遠端電腦的 ID 或連結")
        field.accessibilityIdentifier = "host-id"
        field.setContentHuggingPriority(.required, for: .vertical)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        field.delegate = context.coordinator
        field.inputAccessoryView = context.coordinator.makeBar(for: field)
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        context.coordinator.text = $text
        context.coordinator.onSubmit = onSubmit
        if field.text != text {
            field.text = text
        }
    }

    private static var font: UIFont {
        UIFontMetrics(forTextStyle: .title3).scaledFont(for: .monospacedDigitSystemFont(ofSize: 20, weight: .medium), maximumPointSize: 34)
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        var text: Binding<String>
        var onSubmit: () -> Void
        private weak var field: UITextField?
        private var switcher: UIBarButtonItem?

        init(text: Binding<String>, onSubmit: @escaping () -> Void) {
            self.text = text
            self.onSubmit = onSubmit
        }

        func makeBar(for field: UITextField) -> UIToolbar {
            self.field = field
            let bar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 320, height: 44))
            let switcher = UIBarButtonItem(title: Self.letters, style: .plain, target: self, action: #selector(switchKeyboard))
            let go = UIBarButtonItem(title: t("連線"), style: .done, target: self, action: #selector(submit))
            for item in [switcher, go] { item.tintColor = Palette.accent }
            bar.items = [switcher, UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil), go]
            self.switcher = switcher
            return bar
        }

        private static var letters: String { t("輸入網址") }
        private static var digits: String { t("輸入數字") }

        @objc private func switchKeyboard() {
            guard let field else { return }
            let toLetters = field.keyboardType == .numberPad
            field.keyboardType = toLetters ? .URL : .numberPad
            switcher?.title = toLetters ? Self.digits : Self.letters
            field.reloadInputViews()
        }

        @objc private func submit() {
            field?.resignFirstResponder()
            onSubmit()
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            submit()
            return false
        }

        @objc func changed(_ field: UITextField) {
            let raw = field.text ?? ""
            let next = DeskAddress.formatPartial(raw)
            if next != raw {
                let caret = field.selectedTextRange.map { field.offset(from: field.beginningOfDocument, to: $0.start) } ?? raw.count
                let before = raw.prefix(max(0, caret)).filter { $0.isNumber }.count
                field.text = next
                let offset = HostID.digitCaret(next, before)
                if let position = field.position(from: field.beginningOfDocument, offset: offset) {
                    field.selectedTextRange = field.textRange(from: position, to: position)
                }
            }
            text.wrappedValue = next
        }
    }
}
