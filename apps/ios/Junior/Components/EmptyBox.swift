import SwiftUI

/// Bordered message box for empty lists and load errors.
struct EmptyBox: View {
  let text: String
  var retry: (() -> Void)?

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(text)
        .type(.sm)
        .foregroundStyle(Tokens.textMuted)
      if let retry {
        Button("Retry", action: retry).buttonStyle(.dashboard(.outline))
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .listCard()
  }
}
