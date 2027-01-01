import JuniorKit
import SwiftUI

/// Public / Private picker for a new Thread. Disabled, it only shows the value.
struct VisibilityMenu: View {
  @Binding var visibility: ThreadVisibility
  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Menu {
      Picker("Visibility", selection: $visibility) {
        Label {
          Text("Public")
          Text("Other threads can read it")
        } icon: {
          Image(systemName: "globe")
        }
        .tag(ThreadVisibility.public)
        Label {
          Text("Private")
          Text("Other threads can't see it")
        } icon: {
          Image(systemName: "lock")
        }
        .tag(ThreadVisibility.private)
      }
    } label: {
      HStack(spacing: 6) {
        Icon(visibility == .private ? "lock-keyhole" : "earth", size: 12)
        Text(visibility == .private ? "Private" : "Public")
        if isEnabled { Icon("chevron-down", size: 14) }
      }
      .type(.xs, .medium)
      .foregroundStyle(Tokens.textMuted)
      .padding(.leading, 10)
      .padding(.trailing, isEnabled ? 8 : 10)
      .frame(height: 36)
      .background(Tokens.surfacePanel, in: RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.borderEmphasis))
    }
    .accessibilityLabel("Visibility, \(visibility == .private ? "Private" : "Public")")
  }
}
