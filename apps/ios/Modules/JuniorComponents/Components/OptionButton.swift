import SwiftUI

/// A choice to pick, with a check while it is picked.
public struct OptionButton: View {
  private let label: String
  private let description: String?
  private let suggested: Bool
  private let picked: Bool
  private let action: () -> Void

  public init(
    _ label: String, description: String? = nil, suggested: Bool = false, picked: Bool, action: @escaping () -> Void
  ) {
    self.label = label
    self.description = description
    self.suggested = suggested
    self.picked = picked
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label).type(.sm, .medium).foregroundStyle(Tokens.text)
            if suggested {
              Text("Suggested").type(.xs).foregroundStyle(Tokens.accentText)
            }
          }
          if let description {
            Text(description).type(.xs).foregroundStyle(Tokens.textMuted)
          }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        Icon("check", size: 16).foregroundStyle(Tokens.accentText).opacity(picked ? 1 : 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(minHeight: 44)
      .background(picked ? Tokens.accent.opacity(0.1) : .clear, in: RoundedRectangle(cornerRadius: 6))
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(picked ? Tokens.accent : Tokens.border))
      .contentShape(RoundedRectangle(cornerRadius: 6))
    }
    .buttonStyle(PressableStyle(radius: 6))
    .accessibilityAddTraits(picked ? .isSelected : [])
  }
}
