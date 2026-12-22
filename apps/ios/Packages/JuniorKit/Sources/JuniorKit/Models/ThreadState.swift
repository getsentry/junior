import Foundation

/// `getThread`: the state of one Thread and a cursor to follow it.
public struct ThreadState: Decodable, Sendable {
  public var thread: MCPThread
  /// Newest assistant message. Set only without `after`.
  public var lastReply: MCPMessage?
  /// Messages after `after`, oldest first. Set only with `after`.
  public var messages: [MCPMessage]?
  public var hasMore: Bool?
  /// The latest reasoning of the running Turn. Set only with
  /// `includeReasoning`, and absent from servers older than this field.
  public var reasoning: String?
  /// Outside work that it created or changed, newest first. Absent when there
  /// is none, and from servers older than this field.
  public var linkedWork: [LinkedWork]?
  public var pendingMessages: [PendingMessage]
  public var authorization: PendingAuthorization?
  public var cursor: FollowCursor

  /// A Turn that waits for the viewer to connect an account needs them, so it
  /// does not count as work here.
  public var isWorking: Bool {
    (thread.turnActive || !pendingMessages.isEmpty) && authorization == nil
  }
}
