import JuniorKit
import JuniorState
import SwiftUI

/// The home composer: start a new Conversation (`createConversation`).
/// Attachments are not part of the public API. `docked` puts it at the
/// bottom of the screen, under the list.
public struct NewConversationComposer: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  public var docked = true

  public init(docked: Bool = true) {
    self.docked = docked
  }
  @State private var text = ""
  @State private var visibility: ConversationVisibility = .private
  @State private var sending = false
  @State private var error: String?
  @State private var idempotencyKey = UUID()
  @State private var focused = false
  @State private var dictation = Dictation()

  private var canSend: Bool {
    !sending && dictation.canSend(text)
  }

  public var body: some View {
    if docked {
      ComposerDock { form }
    } else {
      form
    }
  }

  private var form: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let error { InlineError(text: error).padding(.horizontal, 4) }
      ComposerSurface(focused: focused) {
        VStack(alignment: .leading, spacing: 0) {
          ComposerField(
            text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation,
            sendDictation: { if canSend { send() } })
          HStack(spacing: 12) {
            VisibilityMenu(visibility: $visibility)
            Spacer()
            DictationButton(dictation: dictation)
            // During dictation, Send stops it and sends the final text.
            SendButton(enabled: canSend) { dictation.isActive ? dictation.finishAndSend() : send() }
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
        }
      }
    }
  }

  private func send() {
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    sending = true
    error = nil
    Task {
      defer { sending = false }
      do {
        let accepted = try await app.startConversation(
          message, visibility: visibility, idempotencyKey: idempotencyKey)
        text = ""
        idempotencyKey = UUID()
        focused = false
        window.path = [.conversation(accepted.conversationId)]
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
