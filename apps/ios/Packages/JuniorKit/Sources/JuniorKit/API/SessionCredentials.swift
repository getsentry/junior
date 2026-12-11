import Foundation

/// The app's sign-in session. It calls the dashboard API (`/api/*`) and gets
/// the MCP tokens. It ends 30 days after sign-in, and use does not extend it.
/// The MCP grant that it gets ends no later than the session.
public struct SessionCredentials: Codable, Equatable, Sendable {
  public var server: JuniorServer
  public var token: String
  public var expiresAt: Date

  public init(server: JuniorServer, token: String, expiresAt: Date) {
    self.server = server
    self.token = token
    self.expiresAt = expiresAt
  }
}
