import JuniorKit
import JuniorState
import SwiftUI

/// The home composer: start a new Conversation (`createThread`).
/// Pasted and attached images show above the field and send with the
/// message. `docked`
/// puts it at the bottom of the screen, under the list. Ask Junior passes
/// `listens`, to listen at once with Junior under the composer, and
/// `onSent`, to leave after a send. A send of dictation opens the new
/// Conversation, and locked dictation goes on there.
public struct NewConversationComposer: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(DictationHandoff.self) private var handoff
  public var docked = true
  var listens = false
  var onSent: () -> Void = {}

  public init(docked: Bool = true, listens: Bool = false, onSent: @escaping () -> Void = {}) {
    self.docked = docked
    self.listens = listens
    self.onSent = onSent
  }
  @State private var text = ""
  @State private var images: [ComposerImage] = []
  @State private var visibility: ConversationVisibility = .private
  @State private var sending = false
  @State private var error: String?
  @State private var idempotencyKey = UUID()
  @State private var focused = false
  @State private var dictation = Dictation()
  @State private var size = ComposerSize.fitting
  @State private var fieldHeight: CGFloat = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var canSend: Bool {
    !sending && (dictation.canSend(text) || (!images.isEmpty && !dictation.isActive))
  }

  /// With the keyboard up, ComposerField shows Junior in its place.
  private var showsJunior: Bool { listens && dictation.isActive && !focused }

  public var body: some View {
    if docked {
      ComposerDock { form }.listeningJuniorBelow(dictation: dictation, focused: focused)
    } else if listens {
      // Junior is not inset, so it sits on the screen's bottom and left edges.
      VStack(spacing: 0) {
        form.padding(16)
        if showsJunior {
          // Room over Junior's 160pt for the lean and the pop.
          // The form's 16pt and the buttons' 8pt.
          ListeningJunior(dictation: dictation, sendInset: 24).frame(height: 200)
        }
      }
      .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: showsJunior)
    } else {
      form
    }
  }

  private var form: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let error { InlineError(text: error).padding(.horizontal, 4) }
      ComposerSurface(focused: $focused, dictation: dictation) {
        if !images.isEmpty { ComposerImageStrip(images: $images, disabled: sending) }
        HStack(alignment: .top, spacing: 0) {
          // The bottom padding keeps the text clear of the attach button and
          // the visibility menu.
          ComposerField(
            text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation,
            size: $size, onPasteImages: { images = ComposerImage.adding($0, to: images) },
            sendDictation: { if canSend { send(dictated: true) } }
          )
          .padding(.bottom, 44)
          .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.height
          } action: { height in
            fieldHeight = height
          }
          VStack(spacing: 8) {
            ComposerSizeButtons(size: $size, fieldHeight: fieldHeight)
            DictationButton(dictation: dictation)
            // During dictation, Send sends it, and locked dictation keeps listening.
            SendButton(enabled: canSend, countdown: dictation.autoSendCountdown) {
              dictation.isActive ? dictation.finishAndSend() : send()
            }
          }
          .padding(8)
        }
        .overlay(alignment: .bottomLeading) {
          HStack(spacing: 4) {
            ComposerPhotoButton(images: $images, disabled: sending)
            VisibilityMenu(visibility: $visibility)
          }
          .padding(8)
        }
      }
    }
    // Without focus, so no keyboard shows.
    .onAppear {
      guard listens else { return }
      dictation.locked = app.locksAskJuniorDictation
      dictation.start()
    }
    .autoSends(dictation)
  }

  private func send(dictated: Bool = false) {
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    sending = true
    error = nil
    Task {
      defer { sending = false }
      do {
        let accepted = try await app.startConversation(
          message, files: ComposerImage.files(images), visibility: visibility, idempotencyKey: idempotencyKey)
        // Dictation can add words while the send runs.
        text = removingSent(message, from: text)
        images = []
        size = .fitting
        idempotencyKey = UUID()
        focused = false
        onSent()
        // After `onSent`, which can go to the list. Without dictation, the
        // list stays, where the new Conversation shows.
        // Locked dictation still listens, so it moves to the Conversation.
        // This composer gets a new one, so leaving does not stop it.
        if dictated {
          if dictation.isActive {
            handoff.hand(dictation, to: accepted.conversationId)
            dictation = Dictation()
          }
          window.openConversation(accepted.conversationId)
        }
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
