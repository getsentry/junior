import JuniorComponents
import SwiftUI

/// The outline filter button beside a search field, with its choices.
struct FilterMenu<Choices: View>: View {
  let active: Bool
  @ViewBuilder var choices: Choices

  var body: some View {
    Menu {
      choices
    } label: {
      Icon("sliders-horizontal", size: 15)
        .foregroundStyle(active ? Tokens.accentText : Tokens.text)
        .frame(width: 36, height: 36)
        .background(active ? Tokens.accent.opacity(0.1) : Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 6))
        .overlay(
          RoundedRectangle(cornerRadius: 6).strokeBorder(active ? Tokens.accent.opacity(0.6) : Tokens.borderEmphasis))
    }
    .accessibilityLabel(active ? "Filters, on" : "Filters")
  }
}
