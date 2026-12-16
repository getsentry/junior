import Foundation

/// Tokens from Junior's OAuth server, for one API. An access token lasts an
/// hour, each refresh token works once, and a sign-in ends after 30 days.
public struct OAuthCredentials: Codable, Equatable, Sendable {
  public var server: JuniorServer
  public var clientID: OAuthClientID
  public var tokenEndpoint: URL
  public var accessToken: AccessToken
  public var refreshToken: RefreshToken?
  public var expiresAt: Date
  public var scope: String?
  public var api: JuniorAPI

  public init(
    server: JuniorServer, clientID: OAuthClientID, tokenEndpoint: URL, accessToken: AccessToken,
    refreshToken: RefreshToken?,
    expiresAt: Date, scope: String?, api: JuniorAPI = .mcp
  ) {
    self.server = server
    self.clientID = clientID
    self.tokenEndpoint = tokenEndpoint
    self.accessToken = accessToken
    self.refreshToken = refreshToken
    self.expiresAt = expiresAt
    self.scope = scope
    self.api = api
  }

  private enum CodingKeys: String, CodingKey {
    case server, clientID, tokenEndpoint, accessToken, refreshToken, expiresAt, scope, api
  }

  /// Sign-ins saved before the REST API have no `api`; they are for MCP.
  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    server = try container.decode(JuniorServer.self, forKey: .server)
    clientID = try container.decode(OAuthClientID.self, forKey: .clientID)
    tokenEndpoint = try container.decode(URL.self, forKey: .tokenEndpoint)
    accessToken = try container.decode(AccessToken.self, forKey: .accessToken)
    refreshToken = try container.decodeIfPresent(RefreshToken.self, forKey: .refreshToken)
    expiresAt = try container.decode(Date.self, forKey: .expiresAt)
    scope = try container.decodeIfPresent(String.self, forKey: .scope)
    api = try container.decodeIfPresent(JuniorAPI.self, forKey: .api) ?? .mcp
  }

  /// True while the access token has more than a minute left.
  public func isFresh(at now: Date = Date()) -> Bool { expiresAt.timeIntervalSince(now) > 60 }
}
