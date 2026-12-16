import Foundation

/// `sendThreadMessage` and `createThread`.
public struct AcceptedMessage: Decodable, Sendable {
  public var threadId: ThreadID
  public var messageId: MessageID
  /// `accepted`, or `duplicate` when the idempotency key was already used.
  public var status: String
  public var pendingMessages: [PendingMessage]?
  public var authorization: PendingAuthorization?
  public var cursor: FollowCursor
  public var url: String?
}
