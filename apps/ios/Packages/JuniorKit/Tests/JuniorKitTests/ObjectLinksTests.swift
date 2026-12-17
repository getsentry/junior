import Foundation
import Testing

@testable import JuniorKit

@Suite struct ObjectLinksTests {
  private func work(
    _ key: String, _ url: String, title: String? = nil, status: LinkedWorkStatus? = nil,
    type: LinkedWork.ObjectType = .codeChange
  ) -> LinkedWork {
    LinkedWork(
      plugin: "github", key: LinkedWorkKey(key), objectType: type, label: key, title: title, status: status, url: url)
  }

  private var known: KnownObjects {
    KnownObjects([
      work(
        "getsentry/junior#35", "https://github.com/getsentry/junior/pull/35", title: "Fix the retry", status: "open"),
      work("getsentry/junior#36", "https://github.com/getsentry/junior/pull/36"),
    ])
  }

  @Test func namesBareLinksToLinkedWorkForTheirObject() {
    let text = known.titlingLinks(
      in: "Opened https://github.com/getsentry/junior/pull/35/. See https://github.com/getsentry/junior/pull/36, too.")
    #expect(
      text
        == "Opened [Fix the retry (#35)](https://github.com/getsentry/junior/pull/35/). See [getsentry/junior#36](https://github.com/getsentry/junior/pull/36), too."
    )
  }

  @Test func leavesLinksWithTheirOwnTextCodeAndOtherLinks() {
    let source =
      "The [fix](https://github.com/getsentry/junior/pull/35) and `https://github.com/getsentry/junior/pull/35` and https://example.com/a"
    #expect(known.titlingLinks(in: source) == source)
    // A Slack link with a label keeps its label.
    #expect(
      known.titlingLinks(in: "<https://github.com/getsentry/junior/pull/35|the fix>")
        == "[the fix](https://github.com/getsentry/junior/pull/35)")
  }

  @Test func findsTheObjectOfAParagraphThatIsOnlyItsLink() {
    #expect(known.standaloneObject("https://github.com/getsentry/junior/pull/35")?.key == "getsentry/junior#35")
    #expect(known.standaloneObject("<https://github.com/getsentry/junior/pull/36>")?.key == "getsentry/junior#36")
    #expect(known.standaloneObject("See https://github.com/getsentry/junior/pull/35") == nil)
    #expect(known.standaloneObject("https://example.com/a") == nil)
  }

  @Test func resolvesMessageCardsToLinkedWork() {
    let cards = known.cards([
      MessageCardRef(plugin: "github", key: "getsentry/junior#36"),
      MessageCardRef(plugin: "github", key: "getsentry/junior#99"),
    ])
    #expect(cards.map(\.key) == ["getsentry/junior#36"])
  }

  @Test func shortensLongTitlesAndDropsALabelThatRepeatsTheTitle() {
    let long = work("getsentry/junior#1", "https://x.dev/1", title: String(repeating: "a", count: 100))
    #expect(long.linkText == String(repeating: "a", count: 79) + "… (#1)")
    let repeated = work("Deploy web", "https://x.dev/2", title: "Deploy web to production", type: .deployment)
    #expect(repeated.linkText == "Deploy web to production")
  }
}
