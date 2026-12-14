import Foundation

/// One piece of outside work that a Conversation links to
/// (`mcpLinkedWorkSchema`), such as a pull request.
public struct LinkedWork: Decodable, Sendable, Hashable, Identifiable {
  /// With `key`, names the entry in a message's `cards`.
  public var plugin: String
  public var key: String
  /// `code_change`, `task`, `conversation`, and so on. A type from a newer
  /// Junior decodes as it is.
  public var objectType: String
  /// Short reference, such as `getsentry/junior#35`.
  public var label: String
  public var title: String?
  /// Provider state, such as `open` or `merged`.
  public var status: String?
  public var url: String

  public var id: String { "\(plugin):\(key)" }
}
