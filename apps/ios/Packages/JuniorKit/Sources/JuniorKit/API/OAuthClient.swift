import Foundation

/// MCP tokens for one Junior. The app gets them with its sign-in session and
/// refreshes them at the MCP token endpoint. Every Junior knows the app's
/// `clientID`.
public struct OAuthClient: Sendable {
  public let server: JuniorServer
  public let clientID: String
  private let session: URLSession

  public init(server: JuniorServer, clientID: String, session: URLSession = .shared) {
    self.server = server
    self.clientID = clientID
    self.session = session
  }

  /// Get MCP tokens with the app's sign-in session. The grant ends with the
  /// session, and its tokens refresh at the MCP token endpoint.
  public func tokens(for session: SessionCredentials) async throws -> OAuthCredentials {
    var request = URLRequest(url: server.page("/api/client/mcp-token")!)
    request.httpMethod = "POST"
    request.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    return try await send(request, grantType: "session", endpoint: server.page("/api/mcp/oauth/token")!)
  }

  /// Trade the refresh token for new tokens. Throws `.signedOut` when Junior
  /// no longer accepts it.
  public func refresh(_ credentials: OAuthCredentials) async throws -> OAuthCredentials {
    guard let refreshToken = credentials.refreshToken else { throw JuniorAPIError.signedOut }
    return try await token(
      endpoint: credentials.tokenEndpoint, ["grant_type": "refresh_token", "refresh_token": refreshToken])
  }

  private struct TokenResponse: Decodable {
    var access_token: String
    var expires_in: Double?
    var refresh_token: String?
    var scope: String?
  }

  private struct TokenError: Decodable {
    var error: String
    var error_description: String?
  }

  private func token(endpoint: URL, _ fields: [String: String]) async throws -> OAuthCredentials {
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    let form = fields.merging(["client_id": clientID, "resource": server.mcpURL.absoluteString]) { a, _ in a }
    request.httpBody = Data(
      form.sorted { $0.key < $1.key }.map { "\(formEncode($0.key))=\(formEncode($0.value))" }
        .joined(separator: "&").utf8)
    return try await send(request, grantType: fields["grant_type"] ?? "token", endpoint: endpoint)
  }

  /// Send one token request. `endpoint` is where the tokens refresh.
  private func send(_ request: URLRequest, grantType: String, endpoint: URL) async throws -> OAuthCredentials {
    let (data, response) = try await load(request)
    guard response.statusCode == 200 else {
      let error = try? JSONDecoder().decode(TokenError.self, from: data)
      Log.oauth.error(
        "\(grantType, privacy: .public) got HTTP \(response.statusCode, privacy: .public): \(error?.error ?? "no error code", privacy: .public)"
      )
      if error?.error == "invalid_grant", grantType == "refresh_token" { throw JuniorAPIError.signedOut }
      throw JuniorAPIError.signIn(error?.error_description ?? error?.error ?? "Junior returned \(response.statusCode).")
    }
    guard let tokens = try? JSONDecoder().decode(TokenResponse.self, from: data) else {
      throw JuniorAPIError.signIn("Junior sent a token response this app cannot read.")
    }
    return OAuthCredentials(
      server: server, clientID: clientID, tokenEndpoint: endpoint, accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token, expiresAt: Date().addingTimeInterval(tokens.expires_in ?? 3600),
      scope: tokens.scope)
  }

  private func load(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    do {
      let (data, response) = try await session.data(for: request)
      return (data, response as! HTTPURLResponse)
    } catch {
      throw JuniorAPIError.offline(error.localizedDescription)
    }
  }
}
