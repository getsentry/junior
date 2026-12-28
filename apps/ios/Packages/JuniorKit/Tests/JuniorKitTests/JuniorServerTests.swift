import Foundation
import Testing

@testable import JuniorKit

@Suite struct JuniorServerTests {
  @Test func signInSuggestsTheServerOrProductionAfterTheDemo() {
    let local = JuniorServer(baseURL: URL(string: "http://127.0.0.1:4317")!)
    #expect(local.signInSuggestion == local)
    #expect(JuniorServer.production.signInSuggestion == .production)
    #expect(JuniorServer.demo.signInSuggestion == .production)
  }

  @Test func onlyTheDemoHasNoDashboardPages() {
    #expect(JuniorServer.demo.isDemoPage(JuniorServer.demo.page("/conversations/demo-1")))
    #expect(!JuniorServer.demo.isDemoPage(URL(string: "https://github.com/getsentry/junior")))
    #expect(!JuniorServer.demo.isDemoPage(nil))
    #expect(!JuniorServer.production.isDemoPage(JuniorServer.production.page("/inbox")))
  }

  @Test func dashboardPathOfOnlyTheServersLinks() {
    let thread = URL(string: "https://junior-prod.sentry.dev/conversations/local%3Aweb%3Aabc?details=1")!
    #expect(JuniorServer.production.dashboardPath(of: thread) == "/conversations/local%3Aweb%3Aabc?details=1")
    #expect(JuniorServer.production.dashboardPath(of: URL(string: "https://junior-prod.sentry.dev/inbox")!) == "/inbox")
    #expect(JuniorServer.production.dashboardPath(of: URL(string: "https://github.com/getsentry/junior")!) == nil)
    let local = JuniorServer(baseURL: URL(string: "http://127.0.0.1:4317")!)
    #expect(local.dashboardPath(of: thread) == nil)
  }
}
