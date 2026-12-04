import SwiftUI

extension EnvironmentValues {
  @Entry var splitColumn: SplitColumn? = nil
}

/// The narrowest window that shows the split: the 360pt list and its 1pt
/// divider beside an open item at least 400pt wide.
let splitMinWidth: CGFloat = 761

extension GeometryProxy {
  /// The fold of iPhone Duo when it is partly open like a book: a division
  /// that runs top to bottom. Each side of it holds one column, so a narrower
  /// window still shows the split.
  var bookFold: CGRect? {
    guard #available(iOS 27.1, *) else { return nil }
    return reservedRegions(kind: .division).map(\.frame).first { $0.height > $0.width }
  }
}
