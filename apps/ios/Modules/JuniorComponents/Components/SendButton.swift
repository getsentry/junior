import SwiftUI

/// Send button: `text-solid` fill with an inverse icon; muted when disabled.
public struct SendButton: View {
  public let enabled: Bool
  public let action: () -> Void

  public init(enabled: Bool, action: @escaping () -> Void) {
    self.enabled = enabled
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      Icon("send", size: 14)
        .foregroundStyle(enabled ? Tokens.textInverse : Tokens.textMuted)
        .frame(width: 40, height: 36)
        .background(enabled ? Tokens.textSolid : Tokens.fillHover, in: RoundedRectangle(cornerRadius: 6))
        .hitArea()
    }
    // The label shows its own disabled colors; `.plain` would dim them again
    // (`disabled:!opacity-100` on the web).
    .buttonStyle(UndimmedButtonStyle())
    .disabled(!enabled)
    .accessibilityLabel("Send")
    .accessibilityIdentifier("composer-send")
  }
}
