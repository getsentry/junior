import SwiftUI

/// Wrap items onto as many lines as they need.
public struct FlowRow<Item: Hashable, Content: View>: View {
  private let items: [Item]
  private let content: (Item) -> Content

  public init(items: [Item], @ViewBuilder content: @escaping (Item) -> Content) {
    self.items = items
    self.content = content
  }

  public var body: some View {
    FlowLayout(spacing: 6) {
      ForEach(items, id: \.self) { content($0) }
    }
  }
}
