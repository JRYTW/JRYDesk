import JRYDeskCore
import SwiftUI

/// Everything here shows at once, on the page itself.
struct AppearancePage: View {
    @ObservedObject var model: AppModel
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dismiss) private var dismiss

    private var look: Look { model.prefs.look }

    var body: some View {
        FormPage(title: t("外觀"), onDone: { dismiss() }) {
            FormSection(t("主題")) {
                Picker(t("主題"), selection: binding(\.theme)) {
                    Text(t("系統")).tag(Look.Theme.system)
                    Text(t("淺色")).tag(Look.Theme.light)
                    Text(t("深色")).tag(Look.Theme.dark)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("look-theme")
            }
            FormSection(t("配色")) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 76), spacing: 8)], spacing: 12) {
                    ForEach(Look.Colours.allCases, id: \.self) { colours in
                        swatch(colours)
                    }
                }
                .padding(.vertical, 6)
            }
            FormSection {
                size
                Toggle(t("高對比"), isOn: binding(\.contrast))
                    .tint(.pdAccent)
                Toggle(t("減少動態效果"), isOn: binding(\.calm))
                    .tint(.pdAccent)
            }
            FormSection {
                Picker(t("語言"), selection: binding(\.language)) {
                    Text(t("系統")).tag("system")
                    ForEach(Language.allCases, id: \.self) { language in
                        Text(language.name).tag(language.rawValue)
                    }
                }
                .tint(.pdMuted)
                .accessibilityIdentifier("look-language")
            }
        }
    }

    private func binding<Value>(_ part: WritableKeyPath<Look, Value>) -> Binding<Value> {
        Binding(
            get: { model.prefs.look[keyPath: part] },
            set: { value in model.store.setPrefs { $0.look[keyPath: part] = value } }
        )
    }

    // MARK: Colours

    private func swatch(_ colours: Look.Colours) -> some View {
        let chosen = look.colours == colours
        let tones = PaperTones(colours, dark: scheme == .dark, contrast: look.contrast)
        return Button {
            model.store.setPrefs { $0.look.colours = colours }
        } label: {
            VStack(spacing: 6) {
                Circle()
                    .fill(Palette.rgb(tones.accent).color)
                    .frame(width: 40, height: 40)
                    .overlay {
                        if chosen {
                            Image(systemName: "checkmark")
                                .font(.body.weight(.bold))
                                .foregroundColor(Palette.rgb(tones.onAccent).color)
                        }
                    }
                    .padding(4)
                    .overlay(Circle().strokeBorder(chosen ? Color.pdInk : .clear, lineWidth: 2))
                Text(Self.name(colours))
                    .font(.footnote)
                    .foregroundColor(chosen ? .pdInk : .pdMuted)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.name(colours))
        .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { model.store.setPrefs { $0.look.colours = colours } }
        .accessibilityIdentifier("look-" + colours.rawValue)
    }

    private static func name(_ colours: Look.Colours) -> String {
        switch colours {
        case .ember: return t("亮橘")
        case .ocean: return t("海洋")
        case .graphite: return t("石墨")
        case .terracotta: return t("陶土")
        case .plum: return t("梅紫")
        }
    }

    // MARK: Text size

    private var size: some View {
        HStack(spacing: 4) {
            Text(t("字體大小"))
            Spacer(minLength: 8)
            step(-1, "textformat.size.smaller", t("縮小字體"))
            Text(verbatim: "\(look.size)%")
                .monospacedDigit()
                .foregroundColor(.pdMuted)
                .fixedSize()
            step(1, "textformat.size.larger", t("放大字體"))
        }
    }

    private func step(_ by: Int, _ symbol: String, _ label: String) -> some View {
        let next = (Look.sizes.firstIndex(of: look.size) ?? 1) + by
        let possible = Look.sizes.indices.contains(next)
        return IconButton(symbol: symbol, label: label, tint: possible ? .pdAccent : .pdMuted) {
            guard possible else { return }
            model.store.setPrefs { $0.look.size = Look.sizes[next] }
            UIAccessibility.post(notification: .announcement, argument: "\(Look.sizes[next])%")
        }
        .disabled(!possible)
    }
}
