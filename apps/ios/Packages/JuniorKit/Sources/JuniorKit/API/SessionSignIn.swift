import Foundation

/// One sign-in attempt: the authorization code flow with PKCE (RFC 7636).
public struct SessionSignIn: Sendable {
  public let authorizeURL: URL
  let state: String
  let verifier: String
}
