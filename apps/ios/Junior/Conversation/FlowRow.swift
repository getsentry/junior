import SwiftUI

/// Wrap items onto as many lines as they need.
struct FlowRow<Item: Hashable, Content: View>: View {
  let items: [Item]
  @ViewBuilder var content: (Item) -> Content

  var body: some View {
    FlowLayout(spacing: 6) {
      ForEach(items, id: \.self) { content($0) }
    }
  }
}
