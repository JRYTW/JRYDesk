import JRYDeskCore
import SwiftUI

struct ChatPage: View {
    @ObservedObject var model: AppModel
    @State private var text = ""

    private var trimmed: String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(spacing: 0) {
            messages
            composer
        }
        .onAppear { model.session.setChatOpen(true) }
        .onDisappear { model.session.setChatOpen(false) }
    }

    private var messages: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: 8) {
                    if model.state.chat.isEmpty {
                        Text(t("訊息會顯示在電腦的 JRYDesk 視窗。"))
                            .foregroundColor(.pdMuted)
                            .padding(.top, 24)
                    }
                    ForEach(model.state.chat) { item in
                        ChatBubble(item: item)
                            .id(item.id)
                    }
                }
                .padding(18)
            }
            .scrollDismissesKeyboard(.interactively)
            .onAppear { scrollToEnd(reader) }
            .onChange(of: model.state.chat.count) { _ in scrollToEnd(reader) }
        }
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(t("輸入訊息"), text: $text, axis: .vertical)
                .lineLimit(1...4)
                .fieldBox()
                .accessibilityLabel(t("訊息"))
            Button(action: send) {
                Image(systemName: "arrow.up")
                    .font(.body.weight(.bold))
                    .foregroundColor(trimmed.isEmpty ? .pdMuted : .pdOnAccent)
                    .frame(width: 50, height: 50)
                    .paper(trimmed.isEmpty ? .pdRaise : .pdAccent, radius: 14, lift: trimmed.isEmpty ? 0 : 0.6)
            }
            .buttonStyle(.plain)
            .disabled(trimmed.isEmpty)
            .accessibilityLabel(t("送出"))
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
    }

    private func send() {
        if model.session.sendChat(text) {
            text = ""
        }
    }

    private func scrollToEnd(_ reader: ScrollViewProxy) {
        guard let last = model.state.chat.last else { return }
        reader.scrollTo(last.id, anchor: .bottom)
    }
}

private struct ChatBubble: View {
    let item: ChatItem

    var body: some View {
        HStack(spacing: 0) {
            if item.mine { Spacer(minLength: 48) }
            VStack(alignment: item.mine ? .trailing : .leading, spacing: 2) {
                Text(item.text)
                    .textSelection(.enabled)
                Text(formatTime(item.at))
                    .font(.caption2)
                    .opacity(0.8)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .foregroundColor(item.mine ? .pdOnAccent : .pdInk)
            .paper(item.mine ? .pdAccent : .pdSurface, radius: 16, lift: 0.4)
            if !item.mine { Spacer(minLength: 48) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(item.mine ? t("我") : t("電腦"))
        .accessibilityValue(item.text + ", " + formatTime(item.at))
    }
}
