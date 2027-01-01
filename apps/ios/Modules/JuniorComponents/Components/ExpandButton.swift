import SwiftUI

/// Animates the composer to `target`: `.expanded` or `.collapsed`.
struct ExpandButton: View {
  @Binding var size: ComposerSize
  let target: ComposerSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var expands: Bool { target == .expanded }

  var body: some View {
    Button {
      // Here, not on the composer: growth with the draft is not animated.
      withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) { size = target }
    } label: {
      Icon(expands ? "maximize-2" : "minimize-2", size: 14)
        .foregroundStyle(Tokens.text)
        .frame(width: 36, height: 36)
        .background(Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderEmphasis))
        .hitArea()
    }
    // Not `.plain`: a pressed system-style button trails behind the
    // composer's animated resize that its own tap starts.
    .buttonStyle(UndimmedButtonStyle())
    .accessibilityLabel(expands ? "Expand composer" : "Collapse composer")
    .accessibilityIdentifier(expands ? "composer-expand" : "composer-collapse")
  }
}

/// The buttons beside the draft: collapse when expanded, else
/// expand. Grown, it adds collapse once `fieldHeight` has room for it, so
/// the buttons never make the composer taller.
struct ComposerSizeButtons: View {
  @Binding var size: ComposerSize
  /// The height of the field beside the column.
  let fieldHeight: CGFloat

  /// Small enough that one button fits beside a one-line field.
  private static let verticalPadding: CGFloat = 6
  /// Expand and collapse, with the column's spacing and padding.
  private static let pairColumnHeight: CGFloat = 2 * 36 + 8 + 2 * verticalPadding

  var body: some View {
    VStack(spacing: 8) {
      if size == .grown, fieldHeight >= Self.pairColumnHeight {
        ExpandButton(size: $size, target: .expanded)
        ExpandButton(size: $size, target: .collapsed)
      } else {
        ExpandButton(size: $size, target: size == .expanded ? .collapsed : .expanded)
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, Self.verticalPadding)
  }
}
