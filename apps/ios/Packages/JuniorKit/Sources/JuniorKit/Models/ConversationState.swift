import Foundation

/// `getConversation`: the state of one Conversation and a cursor to follow it.
public struct ConversationState: Decodable, Sendable {
  public var conversation: MCPConversation
  /// Newest assistant message. Set only without `after`.
  public var lastReply: MCPMessage?
  /// Messages after `after`, oldest first. Set only with `after`.
  public var messages: [MCPMessage]?
  public var hasMore: Bool?
  /// Outside work that it created or changed, newest first. Absent when there
  /// is none, and from servers older than this field.
  public var linkedWork: [LinkedWork]?
  public var pendingMessages: [PendingMessage]
  public var authorization: PendingAuthorization?
  public var cursor: String
}
