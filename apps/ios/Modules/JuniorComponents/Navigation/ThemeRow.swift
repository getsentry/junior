import JuniorState
import SwiftUI

/// "Theme" with the System / Light / Dark segmented control.
public struct ThemeRow: View {
  @Binding public var theme: ThemeChoice

  public init(theme: Binding<ThemeChoice>) {
    self._theme = theme
  }

  public var body: some View {
    HStack {
      Text("Theme")
        .type(.sm, .semibold)
        .foregroundStyle(Tokens.text)
      Spacer()
      HStack(spacing: 2) {
        segment(.system, "monitor", "System")
        segment(.light, "sun", "Light")
        segment(.dark, "moon", "Dark")
      }
      .padding(2)
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.border))
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
  }

  private func segment(_ choice: ThemeChoice, _ icon: String, _ label: String) -> some View {
    let selected = theme == choice
    return Button {
      theme = choice
    } label: {
      Icon(icon, size: 14)
        .foregroundStyle(selected ? Tokens.text : Tokens.textMuted)
        .frame(width: 40, height: 28)
        .background(selected ? Tokens.surfaceActive : .clear, in: RoundedRectangle(cornerRadius: 6))
        .overlay {
          if selected { RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderInteractive) }
        }
        .hitArea()
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(label) theme")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}
