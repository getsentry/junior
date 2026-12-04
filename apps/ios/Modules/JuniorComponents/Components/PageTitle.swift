import SwiftUI

/// Page title: Outfit 30 light with a hairline under it.
public struct PageTitle: View {
  public let title: String
  public var description: String?

  public init(title: String, description: String? = nil) {
    self.title = title
    self.description = description
  }

  public var body: some View {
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
