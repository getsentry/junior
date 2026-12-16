import Foundation

/// An accepted message that no Turn has read yet.
public struct PendingMessage: Decodable, Sendable, Hashable, Identifiable {
  public var messageId: MessageID
  public var createdAt: Timestamp
  public var author: String?
  public var authorAvatarUrl: String?
  public var text: String
  public var attachments: [Attachment]?
  /// `defer` waits for the running Turn; `interrupt` joins it.
  public var delivery: String

  public var id: MessageID { messageId }
}
