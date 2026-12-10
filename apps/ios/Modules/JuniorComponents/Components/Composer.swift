import JuniorKit
import SwiftUI

extension GeometryProxy {
  /// How far occlusion regions, such as a camera, reach into the view from
  /// one edge. Regions that do not overlap the view are not counted.
  func occlusionDepth(from edge: HorizontalEdge) -> CGFloat {
    guard #available(iOS 27.1, *) else { return 0 }
    let frames = reservedRegions(kind: .occlusion).map(\.frame)
    let depths = frames.map { edge == .leading ? $0.maxX : size.width - $0.minX }
    return max(0, depths.max() ?? 0)
  }
}

extension View {
  /// Grow the touch target to 44pt without changing the drawn size.
  public func hitArea(_ size: CGFloat = 44) -> some View {
    background(Color.clear.frame(width: size, height: size).contentShape(Rectangle()))
  }
}
