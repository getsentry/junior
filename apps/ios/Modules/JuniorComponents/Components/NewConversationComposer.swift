import JuniorKit
import JuniorState
import SwiftUI

/// The home composer: start a new Conversation (`createConversation`).
/// Attachments are not part of the public API. `docked` puts it at the
/// bottom of the screen, under the list.
public struct NewConversationComposer: View {
  @Environment(AppModel.self) private var app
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
    !sending && !dictation.isActive && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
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
          ComposerField(text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation)
          HStack(spacing: 12) {
            VisibilityMenu(visibility: $visibility)
            Spacer()
            DictationButton(dictation: dictation)
            SendButton(enabled: canSend, action: send)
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
        // Stay on the list: the app does not stream the Turn, so the new
        // Conversation would open on an empty transcript.
        _ = try await app.startConversation(
          message, visibility: visibility, idempotencyKey: idempotencyKey)
        text = ""
        idempotencyKey = UUID()
        focused = false
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
