import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// The Thread composer: field, Stop while a Turn runs, and a column
/// of expand, dictation, and Send. While a Turn runs, Send queues the
/// message; "Send now" joins the running Turn. During dictation, Send and
/// Return send it, and locked dictation keeps listening. Pasted and
/// attached images show above the field and send with the message.
struct ThreadComposer: View {
  @Environment(AppModel.self) private var app
  @Environment(DictationHandoff.self) private var handoff
  let model: ThreadModel
  /// After a send succeeds and the transcript has refreshed.
  let sent: () -> Void
  @State private var text = ""
  @State private var images: [ComposerImage] = []
  @State private var focused = false
  @State private var dictation = Dictation()
  @State private var size = ComposerSize.fitting
  @State private var fieldHeight: CGFloat = 0

  private var canSend: Bool {
    // Not before the page loads: the send's refresh needs the cursor.
    model.state != nil && !model.sending
      && (dictation.canSend(text) || (!images.isEmpty && !dictation.isActive))
  }

  /// "Send now" needs the final text, so it waits for the dictation to end.
  private var canSendNow: Bool { working && canSend && !dictation.isActive }

  private var working: Bool { model.thread?.turnActive == true }

  var body: some View {
    ComposerDock(hasAbove: !model.queued.isEmpty || model.state?.authorization != nil) {
      if let authorization = model.state?.authorization {
        AuthorizationPrompt(authorization: authorization)
      }
      QueuedStack(messages: model.queued) { Task { await model.cancelQueued(app) } }
    } content: {
      ComposerSurface(focused: $focused, dictation: dictation) {
        if !images.isEmpty { ComposerImageStrip(images: $images, disabled: model.sending) }
        HStack(alignment: .top, spacing: 0) {
          ComposerField(
            text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation,
            size: $size,
            onSubmit: { if canSend { submit() } },
            onPasteImages: { images = ComposerImage.adding($0, to: images) },
            sendDictation: { if canSend { send(interrupt: false) } }
          )
          // Keeps the text clear of the attach button.
          .padding(.bottom, 44)
          .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.height
          } action: { height in
            fieldHeight = height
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
              ComposerSizeButtons(size: $size, fieldHeight: fieldHeight)
              DictationButton(dictation: dictation)
              SendButton(enabled: canSend, countdown: dictation.autoSendCountdown, action: submit)
                .contextMenu {
                  if canSendNow {
                    Button("Send now", systemImage: "bolt") { send(interrupt: true) }
                  }
                }
                .accessibilityAction(named: "Send now") { if canSendNow { send(interrupt: true) } }
            }
          }
          .padding(8)
        }
        .overlay(alignment: .bottomLeading) {
          ComposerPhotoButton(images: $images, disabled: model.sending).padding(8)
        }
      }
    }
    .listeningJuniorBelow(dictation: dictation, focused: focused)
    // A send during dictation in a new-Thread composer opened this one.
    .onAppear { if let handed = handoff.take(for: model.threadId) { dictation = handed } }
    .autoSends(dictation)
  }

  private func submit() {
    if dictation.isActive { dictation.finishAndSend() } else { send(interrupt: false) }
  }

  private func send(interrupt: Bool) {
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    // Block a second tap before the task starts.
    model.sending = true
    Task {
      if await model.send(message, files: ComposerImage.files(images), interrupt: interrupt, app: app) {
        // Dictation can add words while the send runs.
        text = removingSent(message, from: text)
        images = []
        size = .fitting
        sent()
      }
    }
  }
}

#if DEBUG
  extension ThreadComposer {
    fileprivate init(turnActive: Bool = false, text: String = "", dictation: Dictation = Dictation()) {
      self.init(model: .preview(turnActive: turnActive), sent: {})
      _text = State(initialValue: text)
      _dictation = State(initialValue: dictation)
    }

    fileprivate func previewed(_ scheme: ColorScheme = .dark) -> some View {
      environment(AppModel.preview).environment(DictationHandoff()).preferredColorScheme(scheme)
    }
  }

  #Preview("Empty", traits: .sizeThatFitsLayout) { ThreadComposer().previewed() }
  #Preview("Empty, light", traits: .sizeThatFitsLayout) { ThreadComposer().previewed(.light) }
  #Preview("Four lines", traits: .sizeThatFitsLayout) {
    ThreadComposer(text: "One\nTwo\nThree\nFour").previewed()
  }
  #Preview("Six lines", traits: .sizeThatFitsLayout) {
    ThreadComposer(text: "One\nTwo\nThree\nFour\nFive\nSix").previewed()
  }
  #Preview("Turn running", traits: .sizeThatFitsLayout) { ThreadComposer(turnActive: true).previewed() }
  #Preview("Dictating", traits: .sizeThatFitsLayout) {
    ThreadComposer(dictation: .listening(settled: "Why is checkout slow", guess: "since the last deploy"))
      .previewed()
  }
#endif
