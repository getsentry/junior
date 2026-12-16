import Testing

@testable import JuniorKit

@Suite struct ThreadTitleTests {
  @Test func savesOnlyAChangedTitleThatJuniorTakes() {
    #expect(renamedTitle("  Checkout fix \n", current: "Old") == "Checkout fix")
    #expect(renamedTitle(" Old ", current: "Old") == nil)
    #expect(renamedTitle("   ", current: "Old") == nil)
    #expect(renamedTitle(String(repeating: "a", count: 200), current: "Old") != nil)
    #expect(renamedTitle(String(repeating: "a", count: 201), current: "Old") == nil)
    // Junior counts UTF-16 code units, so 100 emoji fill the limit.
    #expect(renamedTitle(String(repeating: "🚀", count: 101), current: "Old") == nil)
  }

  @Test func appliesASavedTitleOnlyToItsThread() throws {
    let state = try fixture("getThread", as: ThreadState.self)
    let id = state.thread.threadId
    let renamed = state.applying(SavedTitle(threadId: id, title: "Checkout fix"))
    #expect(renamed.thread.title == "Checkout fix")
    let other = state.applying(SavedTitle(threadId: "\(id)-other", title: "Checkout fix"))
    #expect(other.thread.title == state.thread.title)
    #expect(state.applying(nil).thread.title == state.thread.title)
  }
}
