import SwiftUI

/// Opens the expanded composer, or closes it when `expanded`.
public struct ExpandButton: View {
  public let expanded: Bool
  public let action: () -> Void

  public init(expanded: Bool, action: @escaping () -> Void) {
    self.expanded = expanded
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      Icon(expanded ? "minimize-2" : "maximize-2", size: 14)
        .foregroundStyle(Tokens.text)
        .frame(width: 36, height: 36)
        .background(Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderEmphasis))
        .hitArea()
    }
    .buttonStyle(.plain)
    .accessibilityLabel(expanded ? "Collapse composer" : "Expand composer")
    .accessibilityIdentifier(expanded ? "composer-collapse" : "composer-expand")
  }
}
