import Foundation
import Testing
@testable import JuniorKit

final class MemorySessionStore: SessionStore, @unchecked Sendable {
  private let lock = NSLock()
  private var value: SessionCredentials?
  init(_ value: SessionCredentials?) { self.value = value }
  func load() -> SessionCredentials? { lock.withLock { value } }
  func save(_ credentials: SessionCredentials?) { lock.withLock { value = credentials } }
}
