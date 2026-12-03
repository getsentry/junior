import Foundation

public struct ConversationList: Decodable, Sendable {
  public var conversations: [MCPConversation]
}
