import JuniorComponents
import JuniorState
import SwiftUI

/// The Conversation composer: field, Stop while a Turn runs, dictation,
/// Send. While a Turn runs, Send queues the message; "Send now" joins the
/// running Turn.
struct ConversationComposer: View {
  @Environment(AppModel.self) private var app
  let model: ConversationModel
  @State private var text = ""
  @State private var focused = false
  @State private var dictation = Dictation()

  private var canSend: Bool {
    // Not before the page loads: the send's refresh needs the cursor.
    model.state != nil && !model.sending && !dictation.isActive
      && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private var working: Bool { model.conversation?.turnActive == true }

  var body: some View {
    ComposerDock(hasAbove: !model.queued.isEmpty || model.state?.authorization != nil) {
      if let authorization = model.state?.authorization {
        AuthorizationPrompt(authorization: authorization)
      }
      QueuedStack(messages: model.queued) { Task { await model.cancelQueued(app) } }
    } content: {
      ComposerSurface(focused: focused) {
        HStack(alignment: .bottom, spacing: 0) {
          ComposerField(
            text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation
          ) {
            if canSend { send(interrupt: false) }
          }
          HStack(spacing: 12) {
            if working {
              Button {
                Task { await model.stop(app) }
              } label: {
                Group {
                  if model.stopping {
                    ProgressView().controlSize(.mini)
                  } else {
                    RoundedRectangle(cornerRadius: 2).fill(Tokens.text).frame(width: 11, height: 11)
                  }
                }
                .frame(width: 36, height: 36)
                .background(Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderEmphasis))
                .hitArea()
              }
              .buttonStyle(.plain)
              .disabled(model.stopping)
              .accessibilityLabel(model.stopping ? "Stopping" : "Stop")
            }
            DictationButton(dictation: dictation)
            SendButton(enabled: canSend) { send(interrupt: false) }
              .contextMenu {
                if working, canSend {
                  Button("Send now", systemImage: "bolt") { send(interrupt: true) }
                }
              }
              .accessibilityAction(named: "Send now") { if working, canSend { send(interrupt: true) } }
          }
          .padding(8)
        }
      }
    }
  }

  private func send(interrupt: Bool) {
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    // Block a second tap before the task starts.
    model.sending = true
    Task {
      if await model.send(message, interrupt: interrupt, app: app) { text = "" }
    }
  }
}
