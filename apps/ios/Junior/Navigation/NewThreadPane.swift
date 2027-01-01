import JuniorComponents
import JuniorKit
import SwiftUI

/// Threads with none open: start one, as the dashboard's wide home
/// does.
struct NewThreadPane: View {
  var space: Space?

  var body: some View {
    VStack(spacing: 12) {
      Text("What do you need?")
        .type(.xxxl, .medium, family: .display)
        .foregroundStyle(Tokens.text)
        .accessibilityAddTraits(.isHeader)
      NewThreadComposer(space: space, docked: false)
    }
    .frame(maxWidth: 768)
    .padding(.horizontal, 24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Tokens.bg)
    .toolbar(.hidden, for: .navigationBar)
  }
}
