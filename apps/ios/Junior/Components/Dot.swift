import SwiftUI

/// A colored status dot.
struct Dot: View {
  let color: Color
  var size: CGFloat = 6

  var body: some View {
    Circle().fill(color).frame(width: size, height: size).accessibilityHidden(true)
  }
}
