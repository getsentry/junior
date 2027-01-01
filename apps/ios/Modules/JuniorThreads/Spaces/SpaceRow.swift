import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

struct SpaceRow: View {
  @Environment(WindowModel.self) private var window
  let space: Space

  var body: some View {
    Button {
      window.path = [.space(space)]
    } label: {
      HStack(spacing: 12) {
        Icon(isPrivate ? "lock-keyhole" : "earth", size: 15).foregroundStyle(Tokens.textMuted)
        Text(space.name)
          .type(.sm, .medium, family: .display)
          .foregroundStyle(Tokens.text)
          .lineLimit(1)
        Spacer(minLength: 0)
        Icon("chevron-right", size: 14).foregroundStyle(Tokens.textMuted)
      }
      .padding(16)
      .listCard(selected: selected)
      .contentShape(RoundedRectangle(cornerRadius: 8))
    }
    .buttonStyle(PressableStyle(pressedFill: Tokens.fillSoft, scale: 0.99))
    .accessibilityLabel("\(space.name), \(isPrivate ? "Private" : "Public")")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private var isPrivate: Bool { space.visibility == .private }

  /// Open beside the list.
  private var selected: Bool { window.path.first == .space(space) }
}
