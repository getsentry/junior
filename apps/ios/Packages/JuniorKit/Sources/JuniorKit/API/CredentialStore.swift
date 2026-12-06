import Foundation

/// Where sign-in credentials live between launches. The app keeps them in the
/// Keychain.
public protocol CredentialStore: Sendable {
  func load() -> OAuthCredentials?
  func save(_ credentials: OAuthCredentials?)
}
