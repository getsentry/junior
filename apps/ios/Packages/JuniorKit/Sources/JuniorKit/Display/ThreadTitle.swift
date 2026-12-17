import Foundation

/// The longest title that `updateThread` saves
/// (`THREAD_TITLE_MAX_LENGTH`), in UTF-16 code units as Zod counts.
let threadTitleMaxLength = 200

/// The title that a rename saves from `draft`, trimmed as Junior trims it.
/// Nil when there is nothing to save: the title is empty, too long, or the
/// same as `current`.
public func renamedTitle(_ draft: String, current: String) -> String? {
  let title = draft.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !title.isEmpty, title != current, title.utf16.count <= threadTitleMaxLength else { return nil }
  return title
}

/// A title that this app saved for one Thread. A screen that already
/// shows that Thread applies it at once, before its next read.
public struct SavedTitle: Sendable {
  public let threadId: ThreadID
  public let title: String

  public init(threadId: ThreadID, title: String) {
    self.threadId = threadId
    self.title = title
  }
}

extension ThreadState {
  /// This state with `saved` applied, when `saved` is for this Thread.
  public func applying(_ saved: SavedTitle?) -> ThreadState {
    guard let saved, saved.threadId == thread.threadId else { return self }
    var state = self
    state.thread.title = saved.title
    return state
  }
}
