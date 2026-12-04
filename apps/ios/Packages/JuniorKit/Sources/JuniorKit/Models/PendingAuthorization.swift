import Foundation

/// An account that a parked Turn waits for the viewer to connect.
public struct PendingAuthorization: Decodable, Sendable, Hashable {
  public var label: String
  public var url: String
}
