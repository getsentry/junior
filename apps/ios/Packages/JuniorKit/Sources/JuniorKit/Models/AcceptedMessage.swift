import Foundation

/// `sendThreadMessage` and `createThread`.
public struct AcceptedMessage: Decodable, Sendable {
  public struct Status: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let accepted = Self(rawValue: "accepted")
    /// The idempotency key was already used.
    public static let duplicate = Self(rawValue: "duplicate")
  }

  public var threadId: ThreadID
  public var messageId: MessageID
  public var status: Status
  public var pendingMessages: [PendingMessage]?
  public var authorization: PendingAuthorization?
  public var cursor: FollowCursor
  public var url: String?
}
