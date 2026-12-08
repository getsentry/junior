import Foundation

/// The iOS entries under one `### category` header, such as `New Features ✨`.
public struct ChangelogGroup: Equatable, Sendable {
  public let title: String
  /// Markdown, one line for each entry.
  public let entries: [String]

  public init(title: String, entries: [String]) {
    self.title = title
    self.entries = entries
  }
}
