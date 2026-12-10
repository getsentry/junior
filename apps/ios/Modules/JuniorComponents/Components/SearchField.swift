import SwiftUI

/// Compact search field (`SearchInput.tsx`): 36pt, radius 6, `border`.
public struct SearchField: View {
  public let placeholder: String
  @Binding public var text: String

  public init(placeholder: String, text: Binding<String>) {
    self.placeholder = placeholder
    self._text = text
  }

  public var body: some View {
    HStack(spacing: 10) {
      Icon("search", size: 13, stroke: 2.5)
        .foregroundStyle(Tokens.textMuted)
      TextField(
        "", text: $text,
        prompt: Text(placeholder).foregroundStyle(Tokens.textMuted.opacity(0.7))
      )
      .type(.sm)
      .foregroundStyle(Tokens.text)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(.search)
      Button {
        text = ""
      } label: {
        Icon("x", size: 14)
          .foregroundStyle(Tokens.textMuted)
          .frame(width: 24, height: 24)
          .hitArea()
      }
      .buttonStyle(.plain)
      .opacity(text.isEmpty ? 0 : 1)
      .disabled(text.isEmpty)
      .accessibilityLabel("Clear search")
    }
    .padding(.leading, 9)
    .padding(.trailing, 6)
    .frame(height: 36)
    .background(Tokens.overlaySoft, in: RoundedRectangle(cornerRadius: 6))
    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.border))
  }
}
