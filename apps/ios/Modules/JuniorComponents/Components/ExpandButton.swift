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

/// The top of the composer's button column: collapse when expanded, else
/// expand. Grown, it adds collapse once `fieldHeight` has room for it, so
/// the second button never makes the composer taller.
public struct ComposerSizeButtons: View {
  @Binding var size: ComposerSize
  /// The height of the field beside the column.
  let fieldHeight: CGFloat

  /// Expand, collapse, dictation, and Send, with the column's spacing and
  /// padding.
  private static let pairColumnHeight: CGFloat = 4 * 36 + 3 * 8 + 2 * 8

  public init(size: Binding<ComposerSize>, fieldHeight: CGFloat) {
    self._size = size
    self.fieldHeight = fieldHeight
  }

  public var body: some View {
    if size == .grown, fieldHeight >= Self.pairColumnHeight {
      ExpandButton(size: $size, target: .expanded)
      ExpandButton(size: $size, target: .collapsed)
    } else {
      ExpandButton(size: $size, target: size == .expanded ? .collapsed : .expanded)
    }
  }
}
