import Foundation

/// The signed-in User (`getCurrentUser`).
public struct CurrentUser: Decodable, Sendable, Hashable {
  public var email: String
  public var name: String?
}
