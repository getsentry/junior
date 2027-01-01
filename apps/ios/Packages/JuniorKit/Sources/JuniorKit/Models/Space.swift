import Foundation

/// A named home for related Threads (`spaceSchema`).
public struct Space: Decodable, Sendable, Hashable, Identifiable {
  public var id: SpaceID
  public var name: String
  /// Every Thread in the Space has this visibility.
  public var visibility: ThreadVisibility
  /// The Space's other Threads are children of this one. `listThreads` with
  /// the Space's id does not return it.
  public var rootThreadId: ThreadID
}
