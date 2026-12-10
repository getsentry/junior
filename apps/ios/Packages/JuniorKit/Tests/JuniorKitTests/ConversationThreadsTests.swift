import Foundation
import Testing

@testable import JuniorKit

/// A Conversation row whose newest activity is `minute` past 12:00.
private func row(
  _ id: String, minute: Int, treeState: String = "done", watching: Bool = false, _ threads: [[String: Any]] = []
) -> [String: Any] {
  let time = String(format: "2026-08-07T12:%02d:00.000Z", minute)
  var json: [String: Any] = [
    "conversationId": id, "title": id, "status": "done", "turnActive": false, "treeState": treeState,
    "watching": watching, "surface": "api", "startedAt": time, "lastSeenAt": time,
  ]
  if !threads.isEmpty { json["threads"] = threads }
  return json
}

/// A root that holds `threads`, and `omitted` Threads that the server cut.
private func root(_ threads: [[String: Any]], omitted: Int? = nil) throws -> MCPConversation {
  var json = row("root", minute: 0, threads)
  if let omitted { json["omittedThreadCount"] = omitted }
  let data = try JSONSerialization.data(withJSONObject: json)
  return try JSONDecoder.junior.decode(MCPConversation.self, from: data)
}

@Suite struct ConversationThreadsTests {
  @Test func nestsFixtureThreadsDepthFirst() throws {
    let list = try fixture("searchConversations", as: ConversationList.self)
    let root = try #require(list.conversations.first { $0.conversationId == "internal:dashboard-qa" })
    let shown = threadRows(root, expanded: false)
    let thread = "junior:internal:dashboard-qa:thread"
    #expect(shown.rows.map(\.id) == [thread, "\(thread):nested"])
    #expect(shown.rows.map(\.depth) == [0, 1])
    #expect(shown.rows.map(\.conversation.treeState) == [.done, .needsInput])
    #expect(!shown.collapsible)
  }

  @Test func collapsesToTheFirstDirectThreadsInAttentionOrder() throws {
    // Server order, with `b` holding a nested Thread and the oldest activity.
    let root = try root([
      row("a", minute: 5), row("b", minute: 1, [row("b1", minute: 9)]), row("c", minute: 4),
      row("d", minute: 3), row("e", minute: 2),
    ])

    let collapsed = threadRows(root, expanded: false)
    #expect(collapsed.rows.map(\.id) == ["a", "c", "d"])
    #expect(collapsed.collapsible)
    #expect(collapsed.hiddenCount == 3)

    // The open Thread's direct ancestor shows too, with its nested rows.
    let open = threadRows(root, expanded: false, selectedId: "b1")
    #expect(open.rows.map(\.id) == ["a", "c", "d", "b", "b1"])
    #expect(open.rows.map(\.depth) == [0, 0, 0, 0, 1])
    #expect(open.hiddenCount == 1)

    let expanded = threadRows(root, expanded: true)
    #expect(expanded.rows.map(\.id) == ["a", "c", "d", "e", "b", "b1"])
    #expect(expanded.collapsible)
    #expect(expanded.hiddenCount == 0)
  }

  @Test func ordersEachLevelByAttention() throws {
    let root = try root([
      row("done", minute: 9),
      row("watching", minute: 1, watching: true),
      row("working", minute: 2, treeState: "working"),
      row(
        "failed", minute: 3, treeState: "failed",
        [row("quiet", minute: 8), row("needs", minute: 1, treeState: "needs_input")]),
      row("asks", minute: 4, treeState: "needs_input"),
    ])

    let rows = threadRows(root, expanded: true).rows
    #expect(rows.map(\.id) == ["asks", "failed", "needs", "quiet", "working", "watching", "done"])
    #expect(rows.map(\.depth) == [0, 0, 1, 1, 0, 0, 0])
  }

  @Test func countsOmittedThreadsOnlyOnceAllLoadedOnesShow() throws {
    let few = try root([row("a", minute: 1)], omitted: 7)
    #expect(threadRows(few, expanded: false).omittedCount == 7)

    let many = try root((1...4).map { row("t\($0)", minute: $0) }, omitted: 7)
    #expect(threadRows(many, expanded: false).omittedCount == 0)
    #expect(threadRows(many, expanded: true).omittedCount == 7)
  }

  @Test func capsTheIndent() throws {
    let root = try root([
      row("a", minute: 1, [row("b", minute: 1, [row("c", minute: 1, [row("d", minute: 1)])])])
    ])
    let rows = threadRows(root, expanded: false).rows
    #expect(rows.map(\.depth) == [0, 1, 2, 3])
    #expect(rows.map(\.indent) == [0, 1, 2, 2])
  }
}
