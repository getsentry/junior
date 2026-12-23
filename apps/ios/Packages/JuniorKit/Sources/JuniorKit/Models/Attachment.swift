import Foundation

public struct Attachment: Decodable, Sendable, Hashable {
  public var filename: String
  public var contentType: ContentType
  public var bytes: Int
}
