import JuniorKit
import Observation

/// Moves a running dictation from the composer that started a Thread
/// to that Thread's composer, so the microphone keeps listening while
/// the Thread opens. One for each window.
@MainActor @Observable
public final class DictationHandoff {
  @ObservationIgnored private var pending: (threadId: ThreadID, dictation: Dictation)?

  public init() {}

  /// Keeps `dictation` for the composer of `threadId`.
  func hand(_ dictation: Dictation, to threadId: ThreadID) {
    pending = (threadId, dictation)
  }

  /// The dictation handed to `threadId`, if any.
  public func take(for threadId: ThreadID) -> Dictation? {
    guard let pending, pending.threadId == threadId else { return nil }
    self.pending = nil
    return pending.dictation
  }
}
