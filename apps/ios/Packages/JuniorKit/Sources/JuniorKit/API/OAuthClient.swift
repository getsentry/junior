import Foundation

/// OAuth for one Junior. Junior registers no clients: `clientID` is the URL of
/// the app's Client ID Metadata Document, which names the app and lists its
/// redirect URIs.
public struct OAuthClient: Sendable {
  public let server: JuniorServer
  public let clientID: OAuthClientID
  private let session: URLSession

  public init(server: JuniorServer, clientID: OAuthClientID, session: URLSession = .shared) {
    self.server = server
    self.clientID = clientID
    self.session = session
  }

  private struct Metadata: Decodable {
    var issuer: OAuthIssuer
    var authorization_endpoint: URL
    var token_endpoint: URL
  }

  private struct ResourceMetadata: Decodable {
    var resource: String
  }

  /// The API to sign in to: the REST API when this Junior describes it,
  /// else its MCP server.
  func discoverAPI() async -> JuniorAPI {
    let url = server.page("/.well-known/oauth-protected-resource/api")!
    guard let loaded = try? await load(URLRequest(url: url)), loaded.1.statusCode == 200,
      let metadata = try? JSONDecoder().decode(ResourceMetadata.self, from: loaded.0),
      metadata.resource == server.apiURL.absoluteString
    else { return .mcp }
    return .rest
  }

  /// Start a sign-in that returns to `redirectURI`.
  public func begin(redirectURI: RedirectURI) async throws -> OAuthSignIn {
    let api = await discoverAPI()
    // The REST API has its own authorization server, so MCP's stays as MCP
    // clients know it.
    let metadataPath =
      api == .rest ? "/.well-known/oauth-authorization-server/api/oauth" : "/.well-known/oauth-authorization-server"
    let metadataURL = server.page(metadataPath)!
    let (data, response) = try await load(URLRequest(url: metadataURL))
    guard response.statusCode == 200, let metadata = try? JSONDecoder().decode(Metadata.self, from: data) else {
      Log.oauth.error("Sign-in metadata got HTTP \(response.statusCode, privacy: .public)")
      throw JuniorAPIError.signIn("This Junior has no sign-in for apps (\(response.statusCode)).")
    }
    let verifier = CodeVerifier(rawValue: randomToken(bytes: 32))
    let state = OAuthState(rawValue: randomToken(bytes: 16))
    var components = URLComponents(url: metadata.authorization_endpoint, resolvingAgainstBaseURL: false)!
    components.queryItems = [
      URLQueryItem(name: "response_type", value: "code"),
      URLQueryItem(name: "client_id", value: clientID.rawValue),
      URLQueryItem(name: "redirect_uri", value: redirectURI.rawValue),
      URLQueryItem(name: "scope", value: api == .rest ? apiScope : mcpScopes.joined(separator: " ")),
      URLQueryItem(name: "state", value: state.rawValue),
      URLQueryItem(name: "code_challenge", value: codeChallenge(verifier)),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
      URLQueryItem(name: "resource", value: server.resource(api).absoluteString),
    ]
    return OAuthSignIn(
      authorizeURL: components.url!, redirectURI: redirectURI, state: state, verifier: verifier,
      issuer: metadata.issuer, tokenEndpoint: metadata.token_endpoint, api: api)
  }

  /// Finish a sign-in with the URL that the browser returned to.
  public func finish(_ signIn: OAuthSignIn, callback: URL) async throws -> OAuthCredentials {
    let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
    func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
    guard value("state") == signIn.state.rawValue else {
      throw JuniorAPIError.signIn("The sign-in response did not match.")
    }
    if let issuer = value("iss"), issuer != signIn.issuer.rawValue {
      throw JuniorAPIError.signIn("The sign-in response came from another server.")
    }
    if let error = value("error") {
      throw JuniorAPIError.signIn(
        error == "access_denied" ? "You did not allow access." : value("error_description") ?? error)
    }
    guard let code = value("code") else { throw JuniorAPIError.signIn("The sign-in response had no code.") }
    return try await token(
      endpoint: signIn.tokenEndpoint, api: signIn.api,
      [
        "grant_type": "authorization_code", "code": code, "code_verifier": signIn.verifier.rawValue,
        "redirect_uri": signIn.redirectURI.rawValue,
      ])
  }

  /// Trade the refresh token for new tokens. Throws `.signedOut` when Junior
  /// no longer accepts it.
  public func refresh(_ credentials: OAuthCredentials) async throws -> OAuthCredentials {
    guard let refreshToken = credentials.refreshToken else { throw JuniorAPIError.signedOut }
    return try await token(
      endpoint: credentials.tokenEndpoint, api: credentials.api,
      ["grant_type": "refresh_token", "refresh_token": refreshToken.rawValue])
  }

  private struct TokenResponse: Decodable {
    var access_token: AccessToken
    var expires_in: Double?
    var refresh_token: RefreshToken?
    var scope: String?
  }

  private struct TokenError: Decodable {
    var error: String
    var error_description: String?
  }

  private func token(endpoint: URL, api: JuniorAPI, _ fields: [String: String]) async throws -> OAuthCredentials {
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    let form = fields.merging([
      "client_id": clientID.rawValue, "resource": server.resource(api).absoluteString,
    ]) { a, _ in a }
    request.httpBody = Data(
      form.sorted { $0.key < $1.key }.map { "\(formEncode($0.key))=\(formEncode($0.value))" }
        .joined(separator: "&").utf8)
    let (data, response) = try await load(request)
    guard response.statusCode == 200 else {
      let error = try? JSONDecoder().decode(TokenError.self, from: data)
      Log.oauth.error(
        "\(fields["grant_type"] ?? "token", privacy: .public) got HTTP \(response.statusCode, privacy: .public): \(error?.error ?? "no error code", privacy: .public)"
      )
      if error?.error == "invalid_grant", fields["grant_type"] == "refresh_token" { throw JuniorAPIError.signedOut }
      throw JuniorAPIError.signIn(error?.error_description ?? error?.error ?? "Junior returned \(response.statusCode).")
    }
    guard let tokens = try? JSONDecoder().decode(TokenResponse.self, from: data) else {
      throw JuniorAPIError.signIn("Junior sent a token response this app cannot read.")
    }
    return OAuthCredentials(
      server: server, clientID: clientID, tokenEndpoint: endpoint, accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token, expiresAt: Date().addingTimeInterval(tokens.expires_in ?? 3600),
      scope: tokens.scope, api: api)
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
