import JuniorKit
import SwiftUI

/// The message field: 16pt text, 1.625 line height, 48-112pt tall, or all
/// the height it gets when `fillsHeight`. With
/// `onSubmit`, Return on a hardware keyboard calls it, and it sends when the
/// composer can. While `dictation` runs, it shows the dictation preview,
/// then puts the final text at the cursor or in place of the selection.
/// With `showsDictation` false, another field shows the dictation, such as
/// the expanded composer over this one.
public struct ComposerField: View {
  @Binding public var text: String
  public let placeholder: String
  @Binding public var focused: Bool
  public let dictation: Dictation
  public var showsDictation = true
  public var fillsHeight = false
  public var onSubmit: (() -> Void)?
  @State private var selection: NSRange

  public init(
    text: Binding<String>, placeholder: String, focused: Binding<Bool>, dictation: Dictation,
    showsDictation: Bool = true, fillsHeight: Bool = false, onSubmit: (() -> Void)? = nil
  ) {
    self._text = text
    self.placeholder = placeholder
    self._focused = focused
    self.dictation = dictation
    self.showsDictation = showsDictation
    self.fillsHeight = fillsHeight
    self.onSubmit = onSubmit
    // At the end of the draft, such as one the docked composer hands over.
    self._selection = State(initialValue: NSRange(location: text.wrappedValue.utf16.count, length: 0))
  }

  private var dictating: Bool { showsDictation && dictation.isActive }

  public var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      ZStack(alignment: .topLeading) {
        // The text view stays under the preview and keeps focus, and the
        // listening view takes the keyboard's place at its height, so the
        // microphone does not move under a hold.
        MessageTextView(
          text: $text, selection: $selection, focused: $focused,
          keyboardReplacement: dictating ? AnyView(ListeningJunior(dictation: dictation)) : nil,
          placeholder: placeholder, onSubmit: onSubmit, fillsHeight: fillsHeight
        )
        .overlay(alignment: .topLeading) {
          if text.isEmpty {
            Text(placeholder)
              .type(.base, lineHeight: 1.625)
              .foregroundStyle(Tokens.textFaint)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          }
        }
        .opacity(dictating ? 0 : 1)
        .allowsHitTesting(!dictating)
        .accessibilityHidden(dictating)
        if dictating {
          let slot = DictationSlot(text: text, selection: selection)
          DictationPreview(slot: slot, dictation: dictation, fillsHeight: fillsHeight) { dictated in
            let filled = slot.filled(with: dictated)
            text = filled.text
            selection = NSRange(location: filled.cursor, length: 0)
          }
          // Tap the text to stop and fix a word.
          .contentShape(Rectangle())
          .onTapGesture { dictation.finish() }
        }
      }
      if showsDictation, let error = dictation.error { InlineError(text: error) }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 12)
    .frame(minHeight: 48, maxHeight: fillsHeight ? .infinity : nil, alignment: .topLeading)
    .onChange(of: text) { dictation.error = nil }
    // Leaving the screen stops the microphone, unless another field has it.
    .onDisappear { if showsDictation { dictation.cancel() } }
  }
}
