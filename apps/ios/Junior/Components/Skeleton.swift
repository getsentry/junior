import SwiftUI

/// A rounded placeholder block for loading regions. Shimmer stops under
/// Reduce Motion.
struct Skeleton: View {
  var width: CGFloat?
  var height: CGFloat
  var radius: CGFloat = 4
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var phase = false

  var body: some View {
    RoundedRectangle(cornerRadius: radius)
      .fill(Tokens.fillHover)
      .frame(width: width, height: height)
      .opacity(reduceMotion ? 1 : (phase ? 0.55 : 1))
      .animation(reduceMotion ? nil : .easeInOut(duration: 1).repeatForever(), value: phase)
      .onAppear { phase = true }
      .accessibilityHidden(true)
  }
}
