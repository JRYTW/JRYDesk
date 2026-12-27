import JRYDeskCore
import SwiftUI

/// A sheet over the home screen: a title, a button to finish, and a form.
struct FormPage<Content: View>: View {
    let title: String
    var done = t("完成")
    /// Nil: there is no way out.
    let onDone: (() -> Void)?
    @ViewBuilder let content: () -> Content

    var body: some View {
        NavigationStack {
            Form(content: content)
                .scrollDismissesKeyboard(.interactively)
                .scrollContentBackground(.hidden)
                .background(Color.pdBackground.ignoresSafeArea())
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        if let onDone {
                            Button(done, action: onDone)
                                .accessibilityIdentifier("page-done")
                        }
                    }
                }
        }
        .skinned()
    }
}

/// Rows that belong together. The colours of the system for this are too pale on some of our paper.
struct FormSection<Content: View>: View {
    private let title: String
    private let footer: String
    private let content: Content

    init(_ title: String = "", footer: String = "", @ViewBuilder content: () -> Content) {
        self.title = title
        self.footer = footer
        self.content = content()
    }

    var body: some View {
        Section {
            content.listRowBackground(Color.pdSurface.edged(0))
        } header: {
            if !title.isEmpty { Text(title).foregroundColor(.pdMuted) }
        } footer: {
            if !footer.isEmpty { Text(footer).foregroundColor(.pdMuted) }
        }
    }
}

/// One line of a form that does something.
struct FormRow: View {
    private let title: String
    private let symbol: String?
    private let danger: Bool
    private let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, _ symbol: String? = nil, danger: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.symbol = symbol
        self.danger = danger
        self.action = action
    }

    var body: some View {
        Button(role: danger ? .destructive : nil, action: action) {
            if let symbol {
                Label {
                    Text(title).foregroundColor(ink(.pdInk))
                } icon: {
                    Image(systemName: symbol).foregroundColor(ink(.pdAccent))
                }
            } else {
                Text(title).foregroundColor(ink(.pdAccent))
            }
        }
    }

    private func ink(_ color: Color) -> Color {
        if !isEnabled { return .pdMuted }
        return danger ? .pdDanger : color
    }
}

/// A name and its value.
struct InfoRow: View {
    let title: String
    let value: String

    init(_ title: String, _ value: String) {
        self.title = title
        self.value = value
    }

    var body: some View {
        // Below each other when large letters leave no room.
        ViewThatFits(in: .horizontal) {
            HStack {
                Text(title).lineLimit(1)
                Spacer(minLength: 12)
                valueText.lineLimit(1)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                valueText
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }

    private var valueText: some View {
        Text(value)
            .foregroundColor(.pdMuted)
            .monospacedDigit()
    }
}

/// Something went wrong here.
struct FormError: View {
    let text: String

    var body: some View {
        FormSection {
            Text(text)
                .foregroundColor(.pdDanger)
                .onAppear { UIAccessibility.post(notification: .announcement, argument: text) }
                .onChange(of: text) { new in UIAccessibility.post(notification: .announcement, argument: new) }
        }
    }
}
