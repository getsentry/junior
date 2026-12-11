import SwiftUI

/// A colored status dot.
public struct Dot: View {
  public let color: Color
  public var size: CGFloat = 6

  public init(color: Color, size: CGFloat = 6) {
    self.color = color
    self.size = size
  }

  public var body: some View {
    Circle().fill(color).frame(width: size, height: size).accessibilityHidden(true)
  }
}
