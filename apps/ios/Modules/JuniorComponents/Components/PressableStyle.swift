import SwiftUI

/// Plain press feedback: a fill behind the label, as dashboard rows do.
public struct PressableStyle: ButtonStyle {
  public var radius: CGFloat = 8
  public var pressedFill: Color = Tokens.fillHover
  public var scale: CGFloat = 1

  public init(radius: CGFloat = 8, pressedFill: Color = Tokens.fillHover, scale: CGFloat = 1) {
    self.radius = radius
    self.pressedFill = pressedFill
    self.scale = scale
  }

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(
        configuration.isPressed ? pressedFill : .clear, in: RoundedRectangle(cornerRadius: radius)
      )
      .scaleEffect(configuration.isPressed ? scale : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}
