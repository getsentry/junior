import SwiftUI

/// The message field: 16pt text, 1.625 line height, 48-112pt tall. With
/// `onSubmit`, Return on a hardware keyboard calls it, and it sends when the
/// composer can.
public struct ComposerField: View {
  @Binding public var text: String
  public let placeholder: String
  @Binding public var focused: Bool
  public var onSubmit: (() -> Void)?

  public init(text: Binding<String>, placeholder: String, focused: Binding<Bool>, onSubmit: (() -> Void)? = nil) {
    self._text = text
    self.placeholder = placeholder
    self._focused = focused
    self.onSubmit = onSubmit
  }

  public var body: some View {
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
