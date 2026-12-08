import JuniorKit
import SwiftUI

/// The result of `archiveConversations`: each Conversation that it changed.
struct ArchiveResult: Decodable, Sendable {
  struct Row: Decodable, Sendable {
    var conversationId: String
    var archivedAt: Timestamp?
  }

  var conversations: [Row]

  /// The arguments that archive or restore one Conversation and its children.
  static func arguments(conversationId: String, archived: Bool, lastSeenAt: Timestamp) -> [String: JSONValue] {
    [
      "archived": .bool(archived), "applyToChildren": true,
      "conversations": .array([
        .object(["conversationId": .string(conversationId), "lastSeenAt": .string(lastSeenAt.raw)])
      ]),
    ]
  }
}
