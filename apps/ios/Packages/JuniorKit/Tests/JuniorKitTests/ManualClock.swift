import Foundation
import Testing
@testable import JuniorKit

/// A clock that a test moves forward.
final class ManualClock: @unchecked Sendable {
  private let lock = NSLock()
  private var value = Date()
  var now: Date { lock.withLock { value } }
  func advance(_ seconds: TimeInterval) { lock.withLock { value += seconds } }
}
