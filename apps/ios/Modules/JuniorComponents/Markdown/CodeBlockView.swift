import JuniorKit
import SwiftUI

/// Fenced code: wraps lines, GitHub dark/light colors, copy button.
struct CodeBlockView: View {
  let code: String
  let language: String?
  @State private var copied = false

  var body: some View {
    Text(highlighted)
      .type(.sm, family: .mono, lineHeight: 1.625)
      .fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.vertical, 10)
      .padding(.leading, 12)
      .padding(.trailing, 40)
      .panelCard(radius: 6)
      .overlay(alignment: .topTrailing) {
        Button {
          UIPasteboard.general.string = code
          copied = true
          Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
          }
        } label: {
          Icon(copied ? "check" : "copy", size: 14)
            .foregroundStyle(Tokens.textMuted)
            .frame(width: 32, height: 32)
        }
        .buttonStyle(PressableStyle(radius: 6))
        .padding(4)
        .accessibilityLabel(copied ? "Copied" : "Copy code")
      }
  }

  private var highlighted: AttributedString {
    var output = AttributedString()
    for token in highlightCode(code, language: language) {
      var run = AttributedString(token.text)
      run.foregroundColor = CodeColors.color(token.kind)
      output += run
    }
    return output
  }
}
