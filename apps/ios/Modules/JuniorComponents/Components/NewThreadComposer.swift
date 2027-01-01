import JuniorKit
import JuniorState
import SwiftUI

/// The home composer: start a new Thread (`createThread`).
/// Pasted and attached images show above the field and send with the
/// message. `docked`
/// puts it at the bottom of the screen, under the list. Ask Junior passes
/// `listens`, to listen at once with Junior under the composer, and
/// `onSent`, to leave after a send. A send of dictation opens the new
/// Thread, and locked dictation goes on there. In a `space`, the new Thread
/// has the Space's visibility.
public struct NewThreadComposer: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(DictationHandoff.self) private var handoff
  let space: Space?
  public var docked = true
  var listens = false
  var onSent: () -> Void = {}

  public init(
    space: Space? = nil, docked: Bool = true, listens: Bool = false, onSent: @escaping () -> Void = {}
  ) {
    self.space = space
    _visibility = State(initialValue: space?.visibility ?? .private)
    self.docked = docked
    self.listens = listens
    self.onSent = onSent
  }
  @State private var text = ""
  @State private var images: [ComposerImage] = []
  @State private var visibility: ThreadVisibility
  @State private var sending = false
  @State private var error: String?
  @State private var idempotencyKey = UUID()
  @State private var focused = false
  @State private var dictation = Dictation()
  @State private var size = ComposerSize.fitting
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
        ComposerField(
          text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation,
          size: $size, onPasteImages: { images = ComposerImage.adding($0, to: images) },
          sendDictation: { if canSend { send(dictated: true) } }
        )
        HStack(spacing: 8) {
          HStack(spacing: 4) {
            ComposerPhotoButton(images: $images, disabled: sending)
            VisibilityMenu(visibility: $visibility).disabled(space != nil)
          }
          Spacer(minLength: 0)
          DictationButton(dictation: dictation)
          // During dictation, Send sends it, and locked dictation keeps listening.
          SendButton(enabled: canSend, countdown: dictation.autoSendCountdown) {
            dictation.isActive ? dictation.finishAndSend() : send()
          }
        }
        .padding([.horizontal, .bottom], 8)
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
        let accepted = try await app.startThread(
          message, files: ComposerImage.files(images), visibility: visibility, spaceId: space?.id,
          idempotencyKey: idempotencyKey)
        // Dictation can add words while the send runs.
        text = removingSent(message, from: text)
        images = []
        size = .fitting
        idempotencyKey = UUID()
        focused = false
        onSent()
        // After `onSent`, which can go to the list. Without dictation, the
        // list stays, where the new Thread shows.
        // Locked dictation still listens, so it moves to the Thread.
        // This composer gets a new one, so leaving does not stop it.
        if dictated {
          if dictation.isActive {
            handoff.hand(dictation, to: accepted.threadId)
            dictation = Dictation()
          }
          if let space {
            window.path = [.space(space), .thread(accepted.threadId)]
          } else {
            window.openThread(accepted.threadId)
          }
        }
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
