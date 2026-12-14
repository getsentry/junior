import Foundation

/// One Conversation of the demo: the fields that `getThread` returns,
/// whether the viewer's feed lists it, and when its canned reply comes.
struct DemoConversation {
  var summary: JSONObject
  var messages: [JSONObject]
  var linkedWork: JSONValue?
  var pending: [JSONValue]
  var authorization: JSONValue?
  var listed: Bool
  var replyAt: Date?

  var id: String { summary["threadId"]?.string ?? "" }
  var lastSeq: Int { messages.last.map(messageSeq) ?? -1 }
  var lastSeenAt: Date { parsedDate(summary["lastSeenAt"]) }

  /// Titles and summaries, as the real search reads them.
  var searchText: String {
    [summary["title"]?.string, summary["summary"]?.string].compactMap { $0 }.joined(separator: "\n").lowercased()
  }

  /// The `getThread` fields without the cursor and messages.
  var state: JSONObject {
    var state: JSONObject = ["thread": .object(summary), "pendingMessages": .array(pending)]
    state["linkedWork"] = linkedWork
    state["authorization"] = authorization
    return state
  }
}
