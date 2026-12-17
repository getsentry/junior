import Foundation

/// An accepted message that no Turn has read yet.
public struct PendingMessage: Decodable, Sendable, Hashable, Identifiable {
  public struct Delivery: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let `defer` = Self(rawValue: "defer")
    public static let interrupt = Self(rawValue: "interrupt")
  }

  public var messageId: MessageID
  public var createdAt: CreatedAt
  public var author: String?
  public var authorAvatarUrl: String?
  public var text: String
  public var attachments: [Attachment]?
  /// `defer` waits for the running Turn; `interrupt` joins it.
  public var delivery: Delivery

  public var id: MessageID { messageId }
}
