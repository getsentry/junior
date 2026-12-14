import JuniorComponents
import SwiftUI

struct NavRow: View {
  let label: String
  var icon: String?
  var count: Int = 0
  /// Adds "+" to the count: more follow than were counted.
  var countCapped = false
  let active: Bool
  /// Opens a dashboard page in the browser.
  var external = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        if let icon { Icon(icon, size: 16) }
        Text(label)
        if count > 0 {
          Text(countCapped ? "\(count.formatted())+" : count.formatted())
            .type(.xs)
            .monospacedDigit()
            .foregroundStyle(Color.palette(.violet, 200))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color.palette(.violet, 300).opacity(0.2), in: Capsule())
            .padding(.leading, -2)
        }
        Spacer(minLength: 0)
        if external { Icon("external-link", size: 14) }
      }
      .type(.sm, .medium)
      .foregroundStyle(active ? Tokens.accentText : Tokens.textMuted)
      .padding(12)
      .background(active ? Tokens.accent.opacity(0.1) : .clear, in: RoundedRectangle(cornerRadius: 8))
      .contentShape(RoundedRectangle(cornerRadius: 8))
    }
    .buttonStyle(PressableStyle(pressedFill: Tokens.fillSoft))
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityAddTraits(external ? .isLink : [])
    .accessibilityLabel(count > 0 ? "\(label), \(count)" : label)
  }
}
