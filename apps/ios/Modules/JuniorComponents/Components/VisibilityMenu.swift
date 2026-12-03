import JuniorKit
import SwiftUI

/// Public / Private picker for a new Conversation.
struct VisibilityMenu: View {
  @Binding var visibility: ConversationVisibility

  var body: some View {
    Menu {
      Picker("Visibility", selection: $visibility) {
        Label {
          Text("Public")
          Text("Other conversations can read it")
        } icon: {
          Image(systemName: "globe")
        }
        .tag(ConversationVisibility.public)
        Label {
          Text("Private")
          Text("Other conversations can't see it")
        } icon: {
          Image(systemName: "lock")
        }
        .tag(ConversationVisibility.private)
      }
    } label: {
      HStack(spacing: 6) {
        Icon(visibility == .private ? "lock-keyhole" : "earth", size: 12)
        Text(visibility == .private ? "Private" : "Public")
        Icon("chevron-down", size: 14)
      }
      .type(.xs, .medium)
      .foregroundStyle(Tokens.textMuted)
      .padding(.leading, 10)
      .padding(.trailing, 8)
      .frame(height: 36)
      .background(Tokens.surfacePanel, in: RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.borderEmphasis))
    }
    .accessibilityLabel("Visibility, \(visibility == .private ? "Private" : "Public")")
  }
}
