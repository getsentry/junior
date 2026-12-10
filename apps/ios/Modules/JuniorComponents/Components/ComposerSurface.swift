import SwiftUI

/// The rounded composer surface: radius 12, `border-emphasis`,
/// `surface-raised`, soft shadow. A tap on the surface that no control in
/// `content` takes focuses the field, as a tap on the field does.
public struct ComposerSurface<Content: View>: View {
  @Binding public var focused: Bool
  public let dictation: Dictation
  @ViewBuilder public var content: Content

  public init(focused: Binding<Bool>, dictation: Dictation, @ViewBuilder content: () -> Content) {
    self._focused = focused
    self.dictation = dictation
    self.content = content()
  }
  @Environment(\.colorScheme) private var scheme

  public var body: some View {
    // One stack, so the surface frames every view of `content` together.
    VStack(alignment: .leading, spacing: 0) { content }
      .background {
        // Shadow the surface only; a shadow on the content would shadow every control.
        // The tap is on the background, so the text view and the buttons get their own touches.
        RoundedRectangle(cornerRadius: 12)
          .fill(Tokens.surfaceRaised)
          .shadow(
            color: .black.opacity(scheme == .light ? 0.12 : 0.35), radius: scheme == .light ? 10 : 16,
            y: scheme == .light ? 4 : 8)
          .onTapGesture {
            // Focus during dictation would show the keyboard in place of Junior.
            if !dictation.isActive { focused = true }
          }
      }
      .overlay(
        RoundedRectangle(cornerRadius: 12).strokeBorder(focused ? Tokens.focus.opacity(0.7) : Tokens.borderEmphasis))
  }
}
