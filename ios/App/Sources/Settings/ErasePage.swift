import JRYDeskCore
import SwiftUI

/// Deleting the account: what it is, that it is the same person, and that they mean this account, one after the other.
struct ErasePage: View {
    @ObservedObject var model: AppModel
    let onClose: () -> Void
    @State private var known = false
    @State private var typed = ""

    private var account: AccountState { model.account }
    private var email: String { account.me?.account?.email ?? "" }

    var body: some View {
        FormPage(title: t("刪除帳戶"), done: t("取消"), onDone: onClose) {
            if let error = account.error {
                FormError(text: Failures.text(error).line)
            }
            if account.sure {
                FormSection(t("輸入 {email}", ["email": email])) {
                    TextField(t("電子郵件"), text: $typed)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("erase-mail")
                }
                FormSection {
                    FormRow(t("刪除帳戶"), danger: true) { model.accounts.deleteAccount(typed.trimmingCharacters(in: .whitespaces)) }
                        .disabled(account.busy || typed.trimmingCharacters(in: .whitespaces).lowercased() != email.lowercased())
                        .accessibilityIdentifier("erase-go")
                }
            } else {
                FormSection {
                    Label(t("帳戶與所有已登入的裝置"), systemImage: "person.crop.circle.badge.xmark")
                    Label(t("同步的裝置清單"), systemImage: "list.bullet.rectangle")
                    Label(t("會員資格，除非來自授權碼"), systemImage: "creditcard")
                }
                FormSection {
                    Toggle(t("我了解刪除後無法復原"), isOn: $known)
                        .tint(.pdAccent)
                        .accessibilityIdentifier("erase-known")
                }
                FormSection(footer: t("用這個帳戶的 Google 帳號再登入一次，確認是你本人")) {
                    FormRow(t("使用 Google 確認"), "person.crop.circle.badge.checkmark") { model.signIn(again: true) }
                        .disabled(account.busy || !known)
                        .accessibilityIdentifier("erase-confirm")
                }
            }
        }
        .onAppear { model.accounts.keepAccount() }
        .onDisappear { model.accounts.keepAccount() }
        .onChange(of: account.signedIn) { signedIn in
            if !signedIn { onClose() }
        }
    }
}
