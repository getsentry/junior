import Foundation

/// Tokens from Junior's MCP OAuth server. An access token lasts an hour, each
/// refresh token works once, and a sign-in ends after 30 days.
public struct OAuthCredentials: Codable, Equatable, Sendable {
  public var server: JuniorServer
  public var clientID: String
  public var tokenEndpoint: URL
  public var accessToken: String
  public var refreshToken: String?
  public var expiresAt: Date
  public var scope: String?

  public init(
    server: JuniorServer, clientID: String, tokenEndpoint: URL, accessToken: String, refreshToken: String?,
    expiresAt: Date, scope: String?
  ) {
    self.server = server
    self.clientID = clientID
    self.tokenEndpoint = tokenEndpoint
    self.accessToken = accessToken
    self.refreshToken = refreshToken
    self.expiresAt = expiresAt
    self.scope = scope
  }

  /// True while the access token has more than a minute left.
  public func isFresh(at now: Date = Date()) -> Bool { expiresAt.timeIntervalSince(now) > 60 }
}
