import JuniorKit
import SwiftUI

struct PathShape: Shape {
  let paths: [String]
  let grid: CGFloat

  func path(in rect: CGRect) -> Path {
    var path = Path()
    let scale = min(rect.width, rect.height) / grid
    let transform = CGAffineTransform(scaleX: scale, y: scale)
    for data in paths {
      path.addPath(Path(svgPath(data)), transform: transform)
    }
    return path
  }
}
