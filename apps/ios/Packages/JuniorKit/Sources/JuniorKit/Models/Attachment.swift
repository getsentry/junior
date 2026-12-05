import Foundation

public struct Attachment: Decodable, Sendable, Hashable {
  public var filename: String
  public var contentType: String
  public var bytes: Int
}
