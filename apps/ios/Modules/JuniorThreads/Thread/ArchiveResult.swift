import JuniorKit
import SwiftUI

/// The result of `archiveThreads`: each Thread that it changed.
struct ArchiveResult: Decodable, Sendable {
  struct Row: Decodable, Sendable {
    var threadId: ThreadID
    var archivedAt: ArchivedAt?
  }

  var threads: [Row]

  /// The arguments that archive or restore one Thread and its children.
  static func arguments(threadId: ThreadID, archived: Bool, lastSeenAt: LastSeenAt) -> [String: JSONValue] {
    [
      "archived": .bool(archived), "applyToChildren": true,
      "threads": .array([
        .object(["threadId": .string(threadId.rawValue), "lastSeenAt": .string(lastSeenAt.raw)])
      ]),
    ]
  }
}
