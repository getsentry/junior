import JuniorComponents
import SwiftUI

struct EarlierButton: View {
  let loading: Bool
  let action: () -> Void

  var body: some View {
    HStack(spacing: 12) {
      Rectangle().fill(Tokens.border).frame(height: 1)
      Button(loading ? "Loading earlier messages…" : "Show earlier messages", action: action)
        .type(.xs, .medium)
        .foregroundStyle(Tokens.textMuted)
        .disabled(loading)
        .fixedSize()
      Rectangle().fill(Tokens.border).frame(height: 1)
    }
    .padding(.vertical, 8)
  }
}
