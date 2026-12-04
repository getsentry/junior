import SwiftUI

/// A dashboard icon: the Lucide icon the web draws (2pt stroke on a 24pt
/// grid, scaled), or an SF Symbol for names Lucide does not have here.
struct Icon: View {
  let name: String
  var size: CGFloat = 16
  var stroke: CGFloat = 2

  init(_ name: String, size: CGFloat = 16, stroke: CGFloat = 2) {
    self.name = name
    self.size = size
    self.stroke = stroke
  }

  var body: some View {
    Group {
      if let paths = IconPaths.lucide[name] {
        LucideShape(paths: paths)
          .stroke(style: StrokeStyle(lineWidth: stroke * size / 24, lineCap: .round, lineJoin: .round))
      } else {
        Image(systemName: name).font(.system(size: size * 0.86))
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}
