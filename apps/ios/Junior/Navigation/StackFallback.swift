import SwiftUI

/// Pushes the phone stack back behind the drawer: it shrinks, keeps the
/// screen's corners, and dims. SwiftUI's scale would lay the UIKit stack
/// out again in a smaller frame, so the content would reflow, not shrink.
/// This scales how the stack's view draws, and leaves its layout alone.
struct StackFallback: View, @MainActor Animatable {
  /// How open the drawer is, from 0 to 1.
  var depth: CGFloat
  var corners: ScreenCorners

  // SwiftUI interpolates an animatable view's body on each frame, but sends a
  // representable only the animation's end value.
  var animatableData: CGFloat {
    get { depth }
    set { depth = newValue }
  }

  var body: some View { Layers(depth: depth, corners: corners) }
}

private struct Layers: UIViewControllerRepresentable {
  var depth: CGFloat
  var corners: ScreenCorners

  func makeUIViewController(context: Context) -> Controller { Controller() }

  func updateUIViewController(_ controller: Controller, context: Context) {
    controller.apply(depth: depth, corners: corners)
  }

  final class Controller: UIViewController {
    private let dim = UIView()

    func apply(depth: CGFloat, corners: ScreenCorners) {
      // SwiftUI sets the stack's frame, so a transform on the stack would
      // change its bounds. Its host's sublayer transform changes only drawing.
      guard let stack = navigationController?.view, let host = stack.superview else { return }
      let scale = 1 - 0.1 * depth
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      host.layer.sublayerTransform = CATransform3DMakeScale(scale, scale, 1)
      // The transform shrinks the corners too, so they keep the screen's radius.
      let (radius, mask) = corners.layerCorners
      stack.layer.cornerRadius = radius / scale
      stack.layer.maskedCorners = mask
      stack.layer.cornerCurve = .continuous
      stack.layer.masksToBounds = true
      CATransaction.commit()
      if dim.superview !== stack {
        dim.backgroundColor = .black
        dim.isUserInteractionEnabled = false
        dim.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        dim.frame = stack.bounds
        stack.addSubview(dim)
      }
      stack.bringSubviewToFront(dim)
      dim.alpha = 0.3 * depth
    }
  }
}

extension ScreenCorners {
  /// The largest radius, with the corners that have it. A layer has one
  /// radius, so the round corners share it and the rest stay sharp.
  fileprivate var layerCorners: (radius: CGFloat, mask: CACornerMask) {
    var mask: CACornerMask = []
    if topLeft > 0 { mask.insert(.layerMinXMinYCorner) }
    if topRight > 0 { mask.insert(.layerMaxXMinYCorner) }
    if bottomLeft > 0 { mask.insert(.layerMinXMaxYCorner) }
    if bottomRight > 0 { mask.insert(.layerMaxXMaxYCorner) }
    return (max(topLeft, topRight, bottomLeft, bottomRight), mask)
  }
}
