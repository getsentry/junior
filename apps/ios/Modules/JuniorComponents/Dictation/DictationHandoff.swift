import Observation

/// Moves a running dictation from the composer that started a Conversation
/// to that Conversation's composer, so the microphone keeps listening while
/// the Conversation opens. One for each window.
@MainActor @Observable
public final class DictationHandoff {
  @ObservationIgnored private var pending: (conversationId: String, dictation: Dictation)?

  public init() {}

  /// Keeps `dictation` for the composer of `conversationId`.
  func hand(_ dictation: Dictation, to conversationId: String) {
    pending = (conversationId, dictation)
  }

  /// The dictation handed to `conversationId`, if any.
  public func take(for conversationId: String) -> Dictation? {
    guard let pending, pending.conversationId == conversationId else { return nil }
    self.pending = nil
    return pending.dictation
  }
}
