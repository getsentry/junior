import SwiftUI

/// The message field: 16pt text, 1.625 line height, 48-112pt tall. With
/// `onSubmit`, Return on a hardware keyboard calls it, and it sends when the
/// composer can.
struct ComposerField: View {
  @Binding var text: String
  let placeholder: String
  @Binding var focused: Bool
  var onSubmit: (() -> Void)?

  var body: some View {
    MessageTextView(text: $text, focused: $focused, placeholder: placeholder, onSubmit: onSubmit)
      .overlay(alignment: .topLeading) {
        if text.isEmpty {
          Text(placeholder)
            .type(.base, lineHeight: 1.625)
            .foregroundStyle(Tokens.textFaint)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 12)
      .frame(minHeight: 48, alignment: .topLeading)
  }
}
