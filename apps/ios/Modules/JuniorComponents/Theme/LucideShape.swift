import JuniorKit
import SwiftUI

struct LucideShape: Shape {
  let paths: [String]

  func path(in rect: CGRect) -> Path {
    var path = Path()
    let scale = min(rect.width, rect.height) / 24
    let transform = CGAffineTransform(scaleX: scale, y: scale)
    for data in paths {
      path.addPath(Path(svgPath(data)), transform: transform)
    }
    return path
  }
}
