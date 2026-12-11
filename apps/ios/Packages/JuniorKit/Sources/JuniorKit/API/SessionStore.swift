import Foundation

/// Where the dashboard session lives between launches. The app keeps it in
/// the Keychain.
public protocol SessionStore: Sendable {
  func load() -> SessionCredentials?
  func save(_ credentials: SessionCredentials?)
}
