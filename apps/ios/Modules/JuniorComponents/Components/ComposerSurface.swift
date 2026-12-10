import SwiftUI

/// The rounded composer surface: radius 12, `border-emphasis`,
/// `surface-raised`, soft shadow.
public struct ComposerSurface<Content: View>: View {
  public var focused = false
  @ViewBuilder public var content: Content

  public init(focused: Bool = false, @ViewBuilder content: () -> Content) {
    self.focused = focused
    self.content = content()
  }
  @Environment(\.colorScheme) private var scheme

  public var body: some View {
    // One stack, so the surface frames every view of `content` together.
    VStack(alignment: .leading, spacing: 0) { content }
      .background {
        // Shadow the surface only; a shadow on the content would shadow every control.
        RoundedRectangle(cornerRadius: 12)
          .fill(Tokens.surfaceRaised)
          .shadow(
            color: .black.opacity(scheme == .light ? 0.12 : 0.35), radius: scheme == .light ? 10 : 16,
            y: scheme == .light ? 4 : 8)
      }
      .overlay(
        RoundedRectangle(cornerRadius: 12).strokeBorder(focused ? Tokens.focus.opacity(0.7) : Tokens.borderEmphasis))
  }
}
