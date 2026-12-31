import JRYDeskCore
import SwiftUI

/// On the home screen.
struct CastRow: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: "airplayvideo")
                    .font(.title3)
                    .foregroundColor(.pdAccent)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(t("投影到電腦")).font(.subheadline.weight(.semibold))
                    Text(verbatim: "AirPlay")
                        .font(.footnote)
                        .foregroundColor(.pdMuted)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundColor(.pdMuted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressedStyle())
        .paper(radius: 14)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("cast")
    }
}

/// iOS itself shows its screen on the computer; no app can start that.
struct CastPage: View {
    @ObservedObject var model: AppModel
    let onAccount: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        FormPage(title: t("投影到電腦"), onDone: { dismiss() }) {
            FormSection {
                step("desktopcomputer", t("在同一個區域網路的電腦開啟 JRYDesk"))
                step("switch.2", t("打開控制中心，點「螢幕鏡像輸出」"))
                step("airplayvideo", t("選擇你的電腦"))
            }
            if !model.account.member {
                FormSection(footer: t("投影是會員功能，電腦要登入會員帳戶。")) {
                    FormRow(t("查看會員"), "crown", action: onAccount)
                }
            }
        }
    }

    private func step(_ symbol: String, _ text: String) -> some View {
        Label {
            Text(text).foregroundColor(.pdInk)
        } icon: {
            Image(systemName: symbol).foregroundColor(.pdAccent)
        }
    }
}
