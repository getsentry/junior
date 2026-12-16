import Foundation

public struct ThreadVisibility: OpenEnum {
  public let rawValue: String
  public init(rawValue: String) { self.rawValue = rawValue }
  public static let `public` = Self(rawValue: "public")
  public static let `private` = Self(rawValue: "private")
}
