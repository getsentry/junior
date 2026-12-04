import Foundation

public struct MarkdownListItem: Equatable, Sendable {
  public var blocks: [MarkdownBlock]
  /// `true` or `false` for a task list item, `nil` for a plain item.
  public var checked: Bool?
}
