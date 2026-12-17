import Foundation

/// `listThreadMessages`: newest last.
public struct MessagePage: Decodable, Sendable {
  public var messages: [MCPMessage]
  /// Set when older messages can exist.
  public var nextCursor: HistoryCursor?
}
