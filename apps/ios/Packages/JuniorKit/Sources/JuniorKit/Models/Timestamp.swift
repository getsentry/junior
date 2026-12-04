import Foundation

/// A timestamp that keeps the server's exact text. Writes such as archive
/// compare it to the millisecond, and a round trip through `Date` loses that.
public struct Timestamp: Codable, Hashable, Sendable {
  public let raw: String

  public init(raw: String) { self.raw = raw }

  public init(from decoder: Decoder) throws {
    raw = try decoder.singleValueContainer().decode(String.self)
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(raw)
  }

  public var date: Date? { Date.junior(raw) }
}
