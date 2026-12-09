import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Start a private Conversation by voice, as the Ask Junior App Intent asks.
/// It listens at once. Tap the text to stop and fix a word before you send.
public struct DictationSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @State private var dictation = Dictation()
  @State private var text = ""
  @State private var focused = false
  @State private var sending = false
  @State private var error: String?
  @State private var idempotencyKey = UUID()

  public init() {}

  private var canSend: Bool {
    !sending && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  public var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text(dictation.listening ? "Listening…" : "What do you need?")
          .type(.lg, .semibold)
          .foregroundStyle(Tokens.text)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button { window.dictating = false } label: {
          Icon("x", size: 16).foregroundStyle(Tokens.textMuted).frame(width: 36, height: 36)
        }
        .buttonStyle(PressableStyle(radius: 6))
        .disabled(sending)
        .accessibilityLabel("Cancel")
      }
      .padding(.leading, 16)
      .padding(.trailing, 8)
      .padding(.vertical, 10)
      .hairline(.bottom, Tokens.borderSubtle)

      VStack(alignment: .leading, spacing: 6) {
        if let error = error ?? dictation.error { InlineError(text: error).padding(.horizontal, 4) }
        ComposerSurface(focused: focused) {
          VStack(alignment: .leading, spacing: 0) {
            ComposerField(text: $text, placeholder: "Message \(app.agentName)…", focused: $focused)
            HStack {
              Spacer()
              SendButton(enabled: canSend, action: send)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
          }
        }
      }
      .padding(16)
      Spacer(minLength: 0)
    }
    .background(Tokens.bgElevated)
    .presentationDetents([.medium, .large])
    // A send in flight opens its Conversation, so it must not land after you leave.
    .interactiveDismissDisabled(sending)
    .task { await dictation.start() }
    .onDisappear { dictation.cancel() }
    .onChange(of: dictation.text) { _, heard in text = heard }
    .onChange(of: focused) { _, focused in
      if focused { dictation.stop() }
    }
  }

  private func send() {
    dictation.stop()
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    sending = true
    error = nil
    Task {
      defer { sending = false }
      do {
        let accepted = try await app.startConversation(
          message, visibility: .private, idempotencyKey: idempotencyKey)
        window.dictating = false
        window.place = .conversations
        window.path = [.conversation(accepted.conversationId)]
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
