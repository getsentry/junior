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
  /// The author's profile photo: a path on the server that takes the bearer token.
  public var authorAvatarUrl: String?
  public var text: String
  public var attachments: [Attachment]?
  /// Emoji alias names that the agent reacted to the message with, such as
  /// `thumbsup`.
  public var reactions: [String]?
  /// Objects that the message shows as cards, each one an entry of the
  /// Thread's `linkedWork`.
  public var cards: [MessageCardRef]?
  /// How many Events delivered this message, such as Watch Events. Absent
  /// for chat messages.
  public var events: Int?

  public var id: Int { seq }
  public var isAssistant: Bool { role == "assistant" }
}

/// A message card's object (`mcpMessageSchema.cards`): the `plugin` and `key`
/// of a `linkedWork` entry.
public struct MessageCardRef: Decodable, Sendable, Hashable {
  public var plugin: String
  public var key: String
}
