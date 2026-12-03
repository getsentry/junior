import Foundation

/// One user or assistant message (`mcpMessageSchema`). Tool calls are not
/// part of the public API.
public struct MCPMessage: Decodable, Sendable, Hashable, Identifiable {
  public var seq: Int
  public var messageId: String
  public var createdAt: Timestamp
  /// `user` or `assistant`.
  public var role: String
  public var author: String?
  public var text: String
  public var attachments: [Attachment]?
  /// One summary per Event, absent for chat messages.
  public var eventSummaries: [String]?

  public var id: Int { seq }
  public var isAssistant: Bool { role == "assistant" }
}
