import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Start a private Conversation by voice, as the Ask Junior App Intent asks.
/// It listens at once. Tap Send to stop and send, or tap the text or the mic
/// to stop and fix a word first.
public struct DictationSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @State private var dictation = Dictation()
  @State private var text = ""
  @State private var focused = false
  @State private var sending = false
  @State private var error: String?
  @State private var idempotencyKey = UUID()
  @State private var size = ComposerSize.fitting
  @State private var fieldHeight: CGFloat = 0
  @State private var detent = PresentationDetent.medium
  @State private var headerHeight: CGFloat = 0
  @State private var composerHeight: CGFloat = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init() {}

  /// The sheet listens before the field has focus, so no keyboard shows for
  /// ComposerField to swap for Junior. With focus, the swap shows it.
  private var showsJunior: Bool { dictation.isActive && !focused }

  /// With the keyboard up, a sheet that can be large grows to the whole
  /// screen and leaves a gap between the header and the composer. A sheet
  /// that is only as tall as its content sits on the keyboard instead.
  private var fitsContent: Bool {
    focused && (size == .fitting || size == .collapsed) && composerHeight > 0
  }

  private var fittedDetent: PresentationDetent { .height(headerHeight + composerHeight) }

  /// A grown composer with the keyboard up, or an expanded one, takes the
  /// whole screen.
  private var takesScreen: Bool { size == .expanded || (focused && size == .grown) }

  private var canSend: Bool {
    !sending && dictation.canSend(text)
  }

  public var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text(dictation.isActive ? "Listening…" : "What do you need?")
          .type(.lg, .semibold)
          .foregroundStyle(Tokens.text)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button { window.dictating = false } label: {
          Icon("x", size: 16).foregroundStyle(Tokens.textMuted).frame(width: 36, height: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(radius: 6))
        .disabled(sending)
        .accessibilityLabel("Cancel")
      }
      .padding(.leading, 16)
      .padding(.trailing, 8)
      .padding(.vertical, 10)
      .hairline(.bottom, Tokens.borderSubtle)
      .onGeometryChange(for: CGFloat.self) { proxy in
        proxy.size.height
      } action: { height in
        headerHeight = height
      }

      // With no keyboard and no Junior, the composer sits at the bottom of
      // the sheet. With the keyboard, it sits under the header.
      if !focused && !dictation.isActive { Spacer(minLength: 0) }
      VStack(alignment: .leading, spacing: 6) {
        if let error { InlineError(text: error).padding(.horizontal, 4) }
        ComposerSurface(focused: focused) {
          HStack(alignment: .top, spacing: 0) {
            ComposerField(
              text: $text, placeholder: "Message \(app.agentName)…", focused: $focused, dictation: dictation,
              size: $size, sendDictation: { if canSend { send() } }
            )
            .onGeometryChange(for: CGFloat.self) { proxy in
              proxy.size.height
            } action: { height in
              fieldHeight = height
            }
            VStack(spacing: 8) {
              ComposerSizeButtons(size: $size, fieldHeight: fieldHeight)
              DictationButton(dictation: dictation)
              SendButton(enabled: canSend) { dictation.isActive ? dictation.finishAndSend() : send() }
            }
            .padding(8)
          }
        }
      }
      .padding(16)
      // At its natural height while the sheet fits it, so the sheet can grow
      // with the draft.
      .fixedSize(horizontal: false, vertical: fitsContent)
      .onGeometryChange(for: CGFloat.self) { proxy in
        proxy.size.height
      } action: { height in
        composerHeight = height
      }
      // Sized before the space and Junior, so the composer can grow over them.
      .layoutPriority(1)
      if showsJunior {
        ListeningJunior(dictation: dictation)
      } else if focused {
        Spacer(minLength: 0)
      }
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: showsJunior)
    .background(Tokens.bgElevated)
    .presentationDetents(
      fitsContent ? [fittedDetent] : [.medium, .large],
      selection: Binding(
        get: { fitsContent ? fittedDetent : detent },
        set: { if !fitsContent { detent = $0 } })
    )
    .onChange(of: takesScreen) { _, takesScreen in if takesScreen { detent = .large } }
    // A send in flight moves the window to the list, so it must not land after you leave.
    .interactiveDismissDisabled(sending)
    // ComposerField cancels the dictation when the sheet closes.
    .onAppear { dictation.start() }
  }

  private func send() {
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    sending = true
    error = nil
    Task {
      defer { sending = false }
      do {
        _ = try await app.startConversation(
          message, visibility: .private, idempotencyKey: idempotencyKey)
        window.dictating = false
        // The list, as the home composer does: the Turn is not streamed.
        window.go(.conversations)
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
