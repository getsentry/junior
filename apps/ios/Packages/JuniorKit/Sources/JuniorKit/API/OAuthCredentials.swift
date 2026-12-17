import Foundation

/// Tokens from the OAuth server of Junior's REST API. An access token lasts
/// an hour, each refresh token works once, and a sign-in ends after 30 days.
public struct OAuthCredentials: Codable, Equatable, Sendable {
  public var server: JuniorServer
  public var clientID: OAuthClientID
  public var tokenEndpoint: URL
  public var accessToken: AccessToken
  public var refreshToken: RefreshToken?
  public var expiresAt: Date
  public var scope: String?

  public init(
    server: JuniorServer, clientID: OAuthClientID, tokenEndpoint: URL, accessToken: AccessToken,
    refreshToken: RefreshToken?, expiresAt: Date, scope: String?
  ) {
    self.server = server
    self.clientID = clientID
    self.tokenEndpoint = tokenEndpoint
    self.accessToken = accessToken
    self.refreshToken = refreshToken
    self.expiresAt = expiresAt
    self.scope = scope
  }

  private enum CodingKeys: String, CodingKey {
    case server, clientID, tokenEndpoint, accessToken, refreshToken, expiresAt, scope, api
  }

  /// A sign-in to the MCP server, saved by an older app, has no `api` or
  /// has `mcp`. It does not load, so the person signs in again.
  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    guard try container.decodeIfPresent(String.self, forKey: .api) == Self.api else {
      throw DecodingError.dataCorruptedError(forKey: .api, in: container, debugDescription: "Not a REST API sign-in.")
    }
    server = try container.decode(JuniorServer.self, forKey: .server)
    clientID = try container.decode(OAuthClientID.self, forKey: .clientID)
    tokenEndpoint = try container.decode(URL.self, forKey: .tokenEndpoint)
    accessToken = try container.decode(AccessToken.self, forKey: .accessToken)
    refreshToken = try container.decodeIfPresent(RefreshToken.self, forKey: .refreshToken)
    expiresAt = try container.decode(Date.self, forKey: .expiresAt)
    scope = try container.decodeIfPresent(String.self, forKey: .scope)
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(server, forKey: .server)
    try container.encode(clientID, forKey: .clientID)
    try container.encode(tokenEndpoint, forKey: .tokenEndpoint)
    try container.encode(accessToken, forKey: .accessToken)
    try container.encodeIfPresent(refreshToken, forKey: .refreshToken)
    try container.encode(expiresAt, forKey: .expiresAt)
    try container.encodeIfPresent(scope, forKey: .scope)
    try container.encode(Self.api, forKey: .api)
  }

  private static let api = "rest"

  /// True while the access token has more than a minute left.
  public func isFresh(at now: Date = Date()) -> Bool { expiresAt.timeIntervalSince(now) > 60 }
}
