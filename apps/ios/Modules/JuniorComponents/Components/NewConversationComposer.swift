import JuniorKit
import JuniorState
import SwiftUI

/// The home composer: start a new Conversation (`createThread`).
/// Pasted and attached images show above the field and send with the
/// message. `docked`
/// puts it at the bottom of the screen, under the list. Ask Junior passes
/// `listens`, to listen at once with Junior under the composer and stop on
/// a pause, then ask aloud whether to send, and `onSent`, to leave after a
/// send.
public struct NewConversationComposer: View {
  @Environment(AppModel.self) private var app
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
  @State private var sendPrompt = SendPrompt()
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
      if sendPrompt.asking {
        Text("Send it? Say yes or no.")
          .type(.sm)
          .foregroundStyle(Tokens.textMuted)
          .padding(.horizontal, 4)
      }
      ComposerSurface(focused: $focused, dictation: dictation) {
        if !images.isEmpty { ComposerImageStrip(images: $images, disabled: sending) }
        HStack(alignment: .top, spacing: 0) {
          // The bottom padding keeps the text clear of the attach button and
          // the visibility menu.
          ComposerField(
            text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation,
            size: $size, onPasteImages: { images = ComposerImage.adding($0, to: images) },
            sendDictation: { if canSend { send() } }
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
            // During dictation, Send stops it and sends the final text.
            SendButton(enabled: canSend) { dictation.isActive ? dictation.finishAndSend() : send() }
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
      dictation.stopsOnPause = true
      dictation.start()
    }
    // The text that a pause ended is in the field once dictation is idle.
    .onChange(of: dictation.phase) { _, phase in
      if phase != .idle { return sendPrompt.cancel() }
      if dictation.stoppedOnPause, canSend { askToSend() }
    }
    // A tap in the text, to fix a word, is a no.
    .onChange(of: focused) { _, focused in if focused { sendPrompt.cancel() } }
    .onDisappear { sendPrompt.cancel() }
  }

  private func askToSend() {
    Task {
      if await sendPrompt.ask(), canSend { send() }
    }
  }

  private func send() {
    sendPrompt.cancel()
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    sending = true
    error = nil
    Task {
      defer { sending = false }
      do {
        // Stay on the list: the app does not stream the Turn, so the new
        // Conversation would open on an empty transcript.
        _ = try await app.startConversation(
          message, files: ComposerImage.files(images), visibility: visibility, idempotencyKey: idempotencyKey)
        text = ""
        images = []
        size = .fitting
        idempotencyKey = UUID()
        focused = false
        onSent()
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
