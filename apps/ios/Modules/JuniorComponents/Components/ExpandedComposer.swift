import SwiftUI

/// The composer over the whole screen above the keyboard, for long
/// messages. It edits the docked composer's draft and takes over its
/// `dictation`, also one that is running. `ready` is whether the docked
/// composer could send it; Send calls `onSend` and closes.
public struct ExpandedComposer: View {
  @Binding var text: String
  let placeholder: String
  let ready: Bool
  let onSend: () -> Void
  @Environment(\.dismiss) private var dismiss
  let dictation: Dictation
  @State private var focused = true

  public init(
    text: Binding<String>, placeholder: String, dictation: Dictation, ready: Bool, onSend: @escaping () -> Void
  ) {
    self._text = text
    self.placeholder = placeholder
    self.dictation = dictation
    self.ready = ready
    self.onSend = onSend
  }

  private var canSend: Bool { ready && !dictation.isActive }

  public var body: some View {
    ComposerSurface(focused: focused) {
      HStack(alignment: .bottom, spacing: 0) {
        ComposerField(
          text: $text, placeholder: placeholder, focused: $focused, dictation: dictation, fillsHeight: true
        ) {
          if canSend { send() }
        }
        // At the bottom, where the docked composer's buttons are.
        VStack(spacing: 8) {
          // Closing cancels a running dictation, so it waits for the end.
          ExpandButton(expanded: true) { dismiss() }
            .disabled(dictation.isActive)
          DictationButton(dictation: dictation)
          SendButton(enabled: canSend, action: send)
        }
        .padding(8)
      }
    }
    .padding(8)
    .readableWidth()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Tokens.bg)
  }

  private func send() {
    onSend()
    dismiss()
  }
}
