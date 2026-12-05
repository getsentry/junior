import Foundation

/// `sendMessage` and `createConversation`.
public struct AcceptedMessage: Decodable, Sendable {
  public var conversationId: String
  public var messageId: String
  /// `accepted`, or `duplicate` when the idempotency key was already used.
  public var status: String
  public var pendingMessages: [PendingMessage]?
  public var authorization: PendingAuthorization?
  public var cursor: String
  public var url: String?
}
