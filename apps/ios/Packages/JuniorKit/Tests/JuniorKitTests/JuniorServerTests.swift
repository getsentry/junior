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

  @Test func readsTheDashboardPathOfALinkToTheServer() {
    let server = JuniorServer.production
    let conversation = URL(string: "https://junior-prod.sentry.dev/conversations/slack%3AC1%3A1.2")!
    #expect(server.dashboardPath(of: conversation) == "/conversations/slack%3AC1%3A1.2")
    let inbox = URL(string: "https://junior-prod.sentry.dev/inbox?item=i-1")!
    #expect(server.dashboardPath(of: inbox) == "/inbox?item=i-1")
    #expect(server.dashboardPath(of: URL(string: "https://junior.example.com/inbox")!) == nil)
    #expect(server.dashboardPath(of: URL(string: "http://junior-prod.sentry.dev/inbox")!) == nil)
  }

  @Test func marksALinkToOpenOnTheWebOnce() {
    let inbox = URL(string: "https://junior-prod.sentry.dev/inbox?item=i-1")!
    #expect(inbox.onWeb.absoluteString == "https://junior-prod.sentry.dev/inbox?item=i-1&web=1")
    #expect(inbox.onWeb.onWeb == inbox.onWeb)
    let code = URL(string: "https://junior-prod.sentry.dev/code")!
    #expect(code.onWeb.absoluteString == "https://junior-prod.sentry.dev/code?web=1")
  }
}
