import SwiftUI

/// An icon drawn from SVG path data, filled with the foreground style.
struct PathIcon: View {
  let paths: [String]
  let grid: CGFloat
  var size: CGFloat = 12

  var body: some View {
    PathShape(paths: paths, grid: grid)
      .fill(style: FillStyle(eoFill: false))
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

extension PathIcon {
  static func octicon(_ name: String, size: CGFloat = 16) -> PathIcon {
    PathIcon(paths: IconPaths.octicons[name] ?? IconPaths.octicons["file"] ?? [], grid: 16, size: size)
  }

  static func slack(size: CGFloat = 12) -> PathIcon {
    PathIcon(paths: IconPaths.slackMark.paths, grid: IconPaths.slackMark.size, size: size)
  }

  static func github(size: CGFloat = 12) -> PathIcon {
    PathIcon(paths: IconPaths.githubMark.paths, grid: IconPaths.githubMark.size, size: size)
  }
}
