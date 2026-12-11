import SwiftUI

/// A rotating Lucide `loader-circle`; still under Reduce Motion.
public struct Spinner: View {
  public var size: CGFloat = 14

  public init(size: CGFloat = 14) {
    self.size = size
  }
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var turning = false

  public var body: some View {
    Icon("loader-circle", size: size)
      .rotationEffect(.degrees(turning ? 360 : 0))
      .animation(reduceMotion ? nil : .linear(duration: 1).repeatForever(autoreverses: false), value: turning)
      .onAppear { turning = true }
  }
}
