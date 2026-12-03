import SwiftUI

/// Plain press feedback: a fill behind the label, as dashboard rows do.
struct PressableStyle: ButtonStyle {
  var radius: CGFloat = 8
  var pressedFill: Color = Tokens.fillHover
  var scale: CGFloat = 1

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(
        configuration.isPressed ? pressedFill : .clear, in: RoundedRectangle(cornerRadius: radius)
      )
      .scaleEffect(configuration.isPressed ? scale : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}
