import SwiftUI

/// Size a view to its content, but never wider than `width` (CSS max-width).
struct CappedWidth: Layout {
  let width: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let child = subviews.first else { return .zero }
    let capped = min(proposal.width ?? width, width)
    return child.sizeThatFits(ProposedViewSize(width: capped, height: proposal.height))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}
