import JRYDeskCore
import SwiftUI

/// What a member has and the free plan has not; the same list as in packages/i18n/src/perks.ts.
struct PerkList: View {
    private var perks: [(symbol: String, title: String)] {
        [
            ("clock", t("連線時間無限制")),
            ("macwindow.on.rectangle", t("同時控制多台裝置")),
            ("person.2", t("多人同時連到你的電腦")),
            ("airplayvideo", t("手機畫面投影到電腦")),
            ("gamecontroller", t("虛擬按鍵組")),
        ]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(perks, id: \.symbol) { perk in
                HStack(spacing: 14) {
                    Image(systemName: perk.symbol)
                        .font(.system(size: 19))
                        .foregroundColor(.pdAccent)
                        .frame(width: 30)
                        .accessibilityHidden(true)
                    Text(perk.title).foregroundColor(.pdInk)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Once, when this phone belongs to a member for the first time.
struct UnlockView: View {
    @ObservedObject var model: AppModel
    @State private var arrived = false
    @State private var light: CGFloat = -1
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let account = model.account
        let title = t("🎉 恭喜，已解鎖 {plan}", ["plan": account.plan.name])
        ZStack {
            Color.black.opacity(0.45)
                .ignoresSafeArea()
                .accessibilityHidden(true)
            ViewThatFits(in: .vertical) {
                card(account, title)
                ScrollView { card(account, title) }
            }
            .background(Color.pdBackground, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
            .overlay {
                if !still { FallingPaper().allowsHitTesting(false) }
            }
            .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
            .frame(maxWidth: 380)
            .padding(20)
            .scaleEffect(arrived || still ? 1 : 0.9)
            .opacity(arrived ? 1 : 0)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .accessibilityAddTraits(.isModal)
        .skinned()
        .onAppear {
            withAnimation(.spring(response: 0.5, dampingFraction: 0.72)) { arrived = true }
            withAnimation(.easeInOut(duration: 1.3).delay(0.5)) { light = 1 }
            UIAccessibility.post(notification: .screenChanged, argument: title)
        }
    }

    private func card(_ account: AccountState, _ title: String) -> some View {
        VStack(spacing: 20) {
            MemberCard(plan: account.plan, holder: account.title, note: account.memberNote)
                // Without it the card takes all the height that there is.
                .fixedSize(horizontal: false, vertical: true)
                .overlay {
                    if !still {
                        GeometryReader { room in
                            LinearGradient(colors: [.clear, .white.opacity(0.35), .clear], startPoint: .leading, endPoint: .trailing)
                                .frame(width: room.size.width * 0.35)
                                .rotationEffect(.degrees(16))
                                .scaleEffect(y: 1.6)
                                .offset(x: room.size.width * (0.33 + light * 0.95))
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .allowsHitTesting(false)
                    }
                }
            Text(title)
                .font(.title2.weight(.semibold))
                .foregroundColor(.pdInk)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            PerkList()
            Button(t("開始使用")) { model.store.setPrefs { $0.welcomed = true } }
                .buttonStyle(PaperButtonStyle(kind: .go))
                .accessibilityIdentifier("unlock-done")
        }
        .padding(24)
    }
}

/// Pieces of paper that fall once.
private struct FallingPaper: View {
    @State private var start = Date()

    var body: some View {
        TimelineView(.animation) { now in
            Canvas { context, size in
                let time = now.date.timeIntervalSince(start)
                for i in 0..<28 {
                    func r(_ n: Double) -> Double { abs(sin(Double(i + 1) * n) * 10_000).truncatingRemainder(dividingBy: 1) }
                    let part = (time - 0.25 - r(78.2) * 0.7) / (2 + r(37.7) * 1.4)
                    guard part > 0, part < 1 else { continue }
                    var piece = context
                    piece.opacity = part > 0.75 ? (1 - part) * 4 : 1
                    piece.translateBy(x: (Double(i) + r(12.9)) / 28 * size.width + (r(9.4) - 0.5) * 90 * part, y: part * size.height - 14)
                    piece.rotate(by: .degrees((r(4.1) - 0.5) * 900 * part))
                    piece.scaleBy(x: 1, y: abs(cos(part * 12)))
                    let tone: Color = i % 3 == 0 ? Color(uiColor: Palette.rgb(0xDCC189)) : i % 3 == 1 ? .pdAccent : .pdMuted
                    piece.fill(Path(roundedRect: CGRect(x: -3.5, y: -5.5, width: 7, height: 11), cornerRadius: 1.5), with: .color(tone))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

extension AccountState {
    @MainActor var memberNote: String {
        guard plan != .free else { return "" }
        guard let until = me?.until else { return t("永久有效") }
        return t("{date} 到期", ["date": formatDay(until)])
    }
}
