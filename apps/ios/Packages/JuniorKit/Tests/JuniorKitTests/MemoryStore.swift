import Foundation
import Testing
@testable import JuniorKit

final class MemoryStore: CredentialStore, @unchecked Sendable {
  private let lock = NSLock()
  private var value: OAuthCredentials?
  init(_ value: OAuthCredentials?) { self.value = value }
  func load() -> OAuthCredentials? { lock.withLock { value } }
  func save(_ credentials: OAuthCredentials?) { lock.withLock { value = credentials } }
}
