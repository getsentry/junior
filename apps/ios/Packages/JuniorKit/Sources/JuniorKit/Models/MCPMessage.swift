import Foundation

/// One user or assistant message (`mcpMessageSchema`). Tool calls are not
/// part of the public API, except the questions that the agent asked.
public struct MCPMessage: Decodable, Sendable, Hashable, Identifiable {
  public struct Role: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let user = Self(rawValue: "user")
    public static let assistant = Self(rawValue: "assistant")
  }

  public var seq: MessageSeq
  public var messageId: MessageID
  public var createdAt: CreatedAt
  public var role: Role
  public var author: String?
  /// The author's profile photo: a path on the server that takes the bearer token.
  public var authorAvatarUrl: String?
  public var text: String
  public var attachments: [Attachment]?
  /// Objects that the message shows as cards, each one an entry of the
  /// Thread's `linkedWork`.
  public var cards: [MessageCardRef]?
  /// How many Events delivered this message, such as Watch Events. Absent
  /// for chat messages.
  public var events: Int?
  /// Set when another agent sent this message.
  public var from: MessageSender?
  /// Questions that the agent asked. `text` repeats them for an older app.
  public var questions: [MessageQuestion]?
  /// Set when the author answered, dismissed, or took a question.
  public var questionChange: QuestionChange?

  public var id: MessageSeq { seq }
  public var isAssistant: Bool { role == .assistant }
  /// The text that the transcript shows: without the wrapper that an
  /// agent message has.
  public var displayText: String { from?.text ?? text }
}

/// A message card's object (`mcpMessageSchema.cards`): the `plugin` and `key`
/// of a `linkedWork` entry.
public struct MessageCardRef: Decodable, Sendable, Hashable {
  public var plugin: PluginName
  public var key: LinkedWorkKey
}
