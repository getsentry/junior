import SwiftUI

/// The outline of the window's screen: the radius of each of its corners.
/// They can differ, as on iPhone Duo's outer display, whose corners on the
/// hinge side are sharp.
struct ScreenCorners: Shape, Equatable {
  var topLeft: CGFloat = 0
  var topRight: CGFloat = 0
  var bottomLeft: CGFloat = 0
  var bottomRight: CGFloat = 0

  // The corners are the screen's, so they stay put in right-to-left languages.
  var layoutDirectionBehavior: LayoutDirectionBehavior { .fixed }

  func path(in rect: CGRect) -> Path {
    Path(
      roundedRect: rect,
      cornerRadii: RectangleCornerRadii(
        topLeading: topLeft, bottomLeading: bottomLeft, bottomTrailing: bottomRight, topTrailing: topRight),
      style: .continuous)
  }
}
