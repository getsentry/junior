import SwiftUI

/// Where a screen sits when the place's list and the open item show side by
/// side (regular width, such as an iPad). `nil` in the one-stack layout and
/// on screens pushed over the open item.
enum SplitColumn {
  case list
  /// The open item, `AppModel.path.first`. It has nothing to go back to.
  case detailRoot
}
