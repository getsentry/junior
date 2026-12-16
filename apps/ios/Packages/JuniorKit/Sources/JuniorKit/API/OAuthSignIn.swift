import Foundation

/// One sign-in attempt: the authorization code flow with PKCE (RFC 7636).
public struct OAuthSignIn: Sendable {
  public let authorizeURL: URL
  public let redirectURI: RedirectURI
  let state: OAuthState
  let verifier: CodeVerifier
  let issuer: OAuthIssuer
  let tokenEndpoint: URL
  let api: JuniorAPI
}
