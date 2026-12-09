import JuniorComponents
import JuniorState
import SwiftUI

/// The Conversation composer: field, Stop while a Turn runs, and a column
/// of expand, dictation, and Send. While a Turn runs, Send queues the
/// message; "Send now" joins the running Turn.
struct ConversationComposer: View {
  @Environment(AppModel.self) private var app
  let model: ConversationModel
  @State private var text = ""
  @State private var focused = false
  @State private var dictation = Dictation()
  @State private var expanded = false

  /// The draft can send, apart from dictation.
  private var ready: Bool {
    // Not before the page loads: the send's refresh needs the cursor.
    model.state != nil && !model.sending && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private var canSend: Bool { ready && !dictation.isActive }

  private var placeholder: String { "Message \(app.agentName)…" }

  private var working: Bool { model.conversation?.turnActive == true }

  var body: some View {
    ComposerDock(hasAbove: !model.queued.isEmpty || model.state?.authorization != nil) {
      if let authorization = model.state?.authorization {
        AuthorizationPrompt(authorization: authorization)
      }
      QueuedStack(messages: model.queued) { Task { await model.cancelQueued(app) } }
    } content: {
      ComposerSurface(focused: focused) {
        HStack(alignment: .top, spacing: 0) {
          ComposerField(
            text: $text, placeholder: placeholder, focused: $focused, dictation: dictation,
            showsDictation: !expanded
          ) {
            if canSend { send(interrupt: false) }
          }
          HStack(alignment: .bottom, spacing: 12) {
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
            VStack(spacing: 8) {
              ExpandButton(expanded: false) { expanded = true }
              DictationButton(dictation: dictation)
              SendButton(enabled: canSend) { send(interrupt: false) }
                .contextMenu {
                  if working, canSend {
                    Button("Send now", systemImage: "bolt") { send(interrupt: true) }
                  }
                }
                .accessibilityAction(named: "Send now") { if working, canSend { send(interrupt: true) } }
            }
          }
          .padding(8)
        }
      }
    }
    .fullScreenCover(isPresented: $expanded) {
      ExpandedComposer(text: $text, placeholder: placeholder, dictation: dictation, ready: ready) {
        send(interrupt: false)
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
