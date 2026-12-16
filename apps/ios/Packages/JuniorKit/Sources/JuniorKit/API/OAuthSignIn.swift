import Foundation

/// One sign-in attempt: the authorization code flow with PKCE (RFC 7636).
public struct OAuthSignIn: Sendable {
  public let authorizeURL: URL
  public let redirectURI: String
  let state: String
  let verifier: String
  let issuer: String
  let tokenEndpoint: URL
  let api: JuniorAPI
}
