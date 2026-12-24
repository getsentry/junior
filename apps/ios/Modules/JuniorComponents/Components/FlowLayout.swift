import SwiftUI

struct FlowLayout: Layout {
  var spacing: CGFloat
  var lineSpacing: CGFloat?

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var row: CGFloat = 0
    for view in subviews {
      let size = Self.size(of: view, width: width)
      if x > 0, x + size.width > width {
        y += row + (lineSpacing ?? spacing)
        x = 0
        row = 0
      }
      x += size.width + spacing
      row = max(row, size.height)
    }
    return CGSize(width: width == .infinity ? x : width, height: y + row)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var x = bounds.minX
    var y = bounds.minY
    var row: CGFloat = 0
    for view in subviews {
      let size = Self.size(of: view, width: bounds.width)
      if x > bounds.minX, x + size.width > bounds.maxX {
        y += row + (lineSpacing ?? spacing)
        x = bounds.minX
        row = 0
      }
      view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
      x += size.width + spacing
      row = max(row, size.height)
    }
  }

  /// An item's natural size, wrapped to the row when it is wider.
  private static func size(of view: LayoutSubview, width: CGFloat) -> CGSize {
    let ideal = view.sizeThatFits(.unspecified)
    guard width.isFinite, ideal.width > width else { return ideal }
    return view.sizeThatFits(ProposedViewSize(width: width, height: nil))
  }
}
