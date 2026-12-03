import SwiftUI

/// A rotating Lucide `loader-circle`; still under Reduce Motion.
struct Spinner: View {
  var size: CGFloat = 14
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var turning = false

  var body: some View {
    Icon("loader-circle", size: size)
      .rotationEffect(.degrees(turning ? 360 : 0))
      .animation(reduceMotion ? nil : .linear(duration: 1).repeatForever(autoreverses: false), value: turning)
      .onAppear { turning = true }
  }
}
