import Testing

@testable import JuniorKit

@Suite struct InboxMoodTests {
  @Test func getsMoreAnxiousAsItemsPileUp() {
    #expect([0, 1, 3, 4, 9, 10, 250].map { InboxMood(needsYou: $0) } == [
      .clear, .steady, .steady, .antsy, .antsy, .frantic, .frantic,
    ])
  }

  @Test func saysHowManyNeedYou() {
    #expect(InboxMood.needsYou(0) == "Inbox clear")
    #expect(InboxMood.needsYou(1) == "1 needs you")
    #expect(InboxMood.needsYou(12) == "12 need you")
  }
}
