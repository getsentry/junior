import JuniorComponents
import SwiftUI

/// Conversations with none open: start one, as the dashboard's wide home
/// does.
struct NewConversationPane: View {
  var body: some View {
    VStack(spacing: 12) {
      Text("What do you need?")
        .type(.xxxl, .medium, family: .display)
        .foregroundStyle(Tokens.text)
        .accessibilityAddTraits(.isHeader)
      NewConversationComposer(docked: false)
    }
    .frame(maxWidth: 768)
    .padding(.horizontal, 24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Tokens.bg)
    .toolbar(.hidden, for: .navigationBar)
  }
}
