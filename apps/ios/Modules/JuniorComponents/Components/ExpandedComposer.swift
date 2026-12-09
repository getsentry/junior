import SwiftUI

/// The composer over the whole screen above the keyboard, for long
/// messages. It edits the docked composer's draft. `ready` is whether the
/// docked composer could send it; Send calls `onSend` and closes.
public struct ExpandedComposer: View {
  @Binding var text: String
  let placeholder: String
  let ready: Bool
  let onSend: () -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var focused = true
  // Its own: the docked field shows a preview of the same dictation and
  // would insert its text a second time.
  @State private var dictation = Dictation()

  public init(text: Binding<String>, placeholder: String, ready: Bool, onSend: @escaping () -> Void) {
    self._text = text
    self.placeholder = placeholder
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
