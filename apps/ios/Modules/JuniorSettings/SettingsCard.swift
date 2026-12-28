import JuniorComponents
import SwiftUI

/// A raised card: `text-lg font-bold` title, `text-sm` description.
struct SettingsCard<Content: View>: View {
  private let title: String
  private let description: String?
  private let content: Content

  init(_ title: String, description: String? = nil, @ViewBuilder content: () -> Content) {
    self.title = title
    self.description = description
    self.content = content()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      VStack(alignment: .leading, spacing: 4) {
        Text(title).type(.lg, .bold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
        if let description {
          Text(description).type(.sm).foregroundStyle(Tokens.textMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      content
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(20)
    .panelCard(radius: 10)
  }
}
