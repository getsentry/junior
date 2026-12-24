import Foundation
import Testing

@testable import JuniorKit

@Suite struct AppLinkTests {
  @Test func carriesADashboardPath() throws {
    let link = AppLink.inbox(item: "item 1")
    #expect(link.absoluteString == "io.sentry.junior://open/inbox?item=item%201")
    #expect(AppLink.dashboardPath(link) == "/inbox?item=item%201")
    #expect(AppLink.dashboardPath(AppLink.inbox()) == "/inbox")
    #expect(AppLink.dashboardPath(AppLink.automations()) == "/automations")
    #expect(AppLink.dashboardPath(AppLink.automations("daily digest")) == "/automations/daily%20digest")
    #expect(AppLink.dashboardPath(try #require(URL(string: "io.sentry.junior://open"))) == "/")
  }

  @Test func ignoresOtherLinks() throws {
    #expect(AppLink.dashboardPath(try #require(URL(string: "junior-ios://oauth/callback?code=1"))) == nil)
    #expect(AppLink.dashboardPath(try #require(URL(string: "io.sentry.junior://other/inbox"))) == nil)
  }
}
