import Foundation
import Testing

@testable import JuniorKit

@Suite struct InboxFilterTests {
  private func item(_ id: String, needsViewer: Bool = true, _ fields: String = "") throws -> InboxItem {
    let json = """
      {"id":"\(id)","kind":"\(needsViewer ? "action" : "notice")","status":"open","title":"T","body":"B",
      "assignedToEveryone":false,"assignees":[],"canAct":true,"needsViewer":\(needsViewer),"threadIds":[],
      "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"\(fields)}
      """
    return try JSONDecoder.junior.decode(InboxItem.self, from: Data(json.utf8))
  }

  private let question = #","request":{"fields":[{"id":"f","kind":"text","label":"Why"}]}"#
  private func codeChange(kind: String) -> String {
    #","subject":{"id":"1","kind":"\#(kind)","objectType":"code_change"}"#
  }

  @Test func givesEachItemOneType() throws {
    #expect(InboxFilter.askType(of: try item("a", codeChange(kind: "github:pull_request_review"))) == .prs)
    // A question that cites a pull request is a decision.
    #expect(InboxFilter.askType(of: try item("b", codeChange(kind: "question") + question)) == .decisions)
    #expect(InboxFilter.askType(of: try item("c", #","todoId":7"#)) == .todos)
    #expect(InboxFilter.askType(of: try item("d")) == .other)
  }

  @Test func pinnedShowsTheItemsOfPinnedThreads() throws {
    let pinned = try item("a", #","rootThreadId":"t1""#)
    let items = [pinned, try item("b", #","rootThreadId":"t2""#), try item("c")]
    #expect(items.filter { InboxFilter.pinned.includes($0, pinned: ["t1"]) } == [pinned])
    #expect(items.allSatisfy { InboxFilter.all.includes($0, pinned: []) })
  }

  @Test func countsWhatWaitsAndHidesEmptyTypes() throws {
    let items = [try item("a", question), try item("b", question), try item("c", needsViewer: false)]
    let counts = InboxFilter.counts(of: items, hasMore: true)
    #expect(counts == [.other: 0, .prs: 0, .decisions: 2, .todos: 0, .all: 2])
    #expect(InboxFilter.shown(selected: .all, counts: counts) == [.decisions, .pinned, .all])
    #expect(InboxFilter.shown(selected: .prs, counts: counts) == [.prs, .decisions, .pinned, .all])
    // More waiting items can follow, so no count is known and each tab shows.
    let partial = InboxFilter.counts(of: [try item("a", question)], hasMore: true)
    #expect(partial.isEmpty)
    #expect(InboxFilter.shown(selected: .all, counts: partial) == InboxFilter.allCases)
  }
}
