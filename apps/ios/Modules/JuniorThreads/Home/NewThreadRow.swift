import JuniorComponents
import JuniorState
import SwiftUI

/// Above the list beside the open item: closes it to show the
/// new-thread composer (`ThreadSidebar.tsx`).
struct NewThreadRow: View {
  @Environment(WindowModel.self) private var window

  var body: some View {
    Button {
      window.path = []
    } label: {
      HStack(spacing: 8) {
        Icon("pencil", size: 12)
          .foregroundStyle(Tokens.accentText)
          .frame(width: 18, height: 18)
          .background(Tokens.accent.opacity(0.18), in: RoundedRectangle(cornerRadius: 6))
        Text("New thread").type(.sm, .medium).foregroundStyle(Tokens.text)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(window.path.isEmpty ? Tokens.fillHover : .clear, in: RoundedRectangle(cornerRadius: 8))
      .contentShape(RoundedRectangle(cornerRadius: 8))
    }
    .buttonStyle(PressableStyle(pressedFill: Tokens.fillSoft))
    .accessibilityAddTraits(window.path.isEmpty ? .isSelected : [])
  }
}
