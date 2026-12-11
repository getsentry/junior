import SwiftUI

/// A rounded placeholder block for loading regions. Shimmer stops under
/// Reduce Motion.
public struct Skeleton: View {
  public var width: CGFloat?
  public var height: CGFloat
  public var radius: CGFloat = 4

  public init(width: CGFloat? = nil, height: CGFloat, radius: CGFloat = 4) {
    self.width = width
    self.height = height
    self.radius = radius
  }
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var phase = false

  public var body: some View {
    RoundedRectangle(cornerRadius: radius)
      .fill(Tokens.fillHover)
      .frame(width: width, height: height)
      .opacity(reduceMotion ? 1 : (phase ? 0.55 : 1))
      .animation(reduceMotion ? nil : .easeInOut(duration: 1).repeatForever(), value: phase)
      .onAppear { phase = true }
      .accessibilityHidden(true)
  }
}
