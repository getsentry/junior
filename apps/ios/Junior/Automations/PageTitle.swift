import SwiftUI

/// Page title: Outfit 30 light with a hairline under it.
struct PageTitle: View {
  let title: String
  var description: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .type(.xxxl, .light, family: .display, lineHeight: 1)
        .tracking(-0.9)
        .foregroundStyle(Tokens.text)
        .accessibilityAddTraits(.isHeader)
      if let description {
        Text(description).type(.xs, lineHeight: 1.625).foregroundStyle(Tokens.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.bottom, 16)
    .hairline(.bottom, Tokens.borderSubtle)
  }
}
