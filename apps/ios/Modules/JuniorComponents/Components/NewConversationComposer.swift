import JuniorKit
import JuniorState
import SwiftUI

/// The home composer: start a new Conversation (`createConversation`).
/// Pasted images show above the field and send with the message. `docked`
/// puts it at the bottom of the screen, under the list.
public struct NewConversationComposer: View {
  @Environment(AppModel.self) private var app
  public var docked = true

  public init(docked: Bool = true) {
    self.docked = docked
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

  private var canSend: Bool {
    !sending && (dictation.canSend(text) || (!images.isEmpty && !dictation.isActive))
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
        if !images.isEmpty { ComposerImageStrip(images: $images, disabled: sending) }
        HStack(alignment: .top, spacing: 0) {
          // The bottom padding keeps the text clear of the visibility menu.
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
          VisibilityMenu(visibility: $visibility).padding(8)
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
          message, files: ComposerImage.files(images), visibility: visibility, idempotencyKey: idempotencyKey)
        text = ""
        images = []
        size = .fitting
        idempotencyKey = UUID()
        focused = false
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
