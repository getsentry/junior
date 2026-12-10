import JuniorKit
import Observation
import SwiftUI
import UIKit

/// One window's navigation: its place, the open item and what is pushed over
/// it, and the drawer. Each iPad window has its own, so two windows can show
/// different work side by side.
@MainActor
@Observable
public final class WindowModel {
  public var place: Place = .conversations
  public var path: [Route] = []
  public var drawerOpen = false
  /// A demo link to a dashboard page was opened.
  public var demoWebNotice = false
  /// Focus the home search field ("Go to conversation").
  public var focusSearch = false
  /// Open the Conversation's details on arrival (`?details=1`).
  public var openDetails = false
  /// Open the rename prompt on arrival (`?rename=1`).
  public var openRename = false
  /// The changelog sheet, which the drawer opens.
  public var changelogOpen = false
  /// The sheet that starts a Conversation by voice.
  public var dictating = false
  /// The first-launch sheet that asks for the dictation permissions.
  public var voiceOnboarding = false

  private let app: AppModel

  public init(app: AppModel, open: String? = LaunchOptions.current.open) {
    self.app = app
    if let open { self.open(dashboardPath: open) }
  }

  /// Open a dashboard path (`/`, `/inbox?item=…`, `/conversations/…`,
  /// `/automations/…`, `/settings`) the way the web router does.
  public func open(dashboardPath: String) {
    guard let components = URLComponents(string: dashboardPath) else { return }
    let parts = components.path.split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
    let item = components.queryItems?.first { $0.name == "item" }?.value
    drawerOpen = false
    switch parts.first {
    case "conversations" where parts.count > 1:
      place = .conversations
      path = [.conversation(parts[1])]
    case "inbox":
      place = .inbox
      path = item.map { [.inboxItem($0)] } ?? []
    case "automations" where parts.count > 1 && parts[1] != "runs":
      place = .automations
      path = [.automation(parts[1])]
    case "automations":
      place = .automations
      path = []
    case "settings":
      path = [.settings]
    default:
      place = .conversations
      path = []
    }
    // `?drawer=1` opens the navigation drawer over the page (screenshots).
    drawerOpen = components.queryItems?.contains { $0.name == "drawer" } == true
    openDetails = components.queryItems?.contains { $0.name == "details" } == true
    openRename = components.queryItems?.contains { $0.name == "rename" } == true
    // `/settings?changelog=1` opens the full changelog (screenshots).
    changelogOpen = components.queryItems?.contains { $0.name == "changelog" } == true
  }

  public func go(_ place: Place) {
    self.place = place
    path = []
    drawerOpen = false
  }

  /// Open a dashboard page in the default browser, for what the public API
  /// cannot do (answer a Review item, change an Automation).
  public func openOnWeb(_ dashboardPath: String) {
    show(app.server.page(dashboardPath))
  }

  /// Open a link from a tool result, such as a dashboard or Slack URL.
  public func openLink(_ link: String?) {
    guard let link, let url = URL(string: link) else { return }
    show(url)
  }

  /// Open a universal link, such as a dashboard link in Slack. Before sign-in,
  /// or for another server, it opens on the web.
  public func openUniversalLink(_ url: URL) {
    if app.signedIn, let path = app.server.dashboardPath(of: url) {
      open(dashboardPath: path)
    } else {
      show(url.onWeb)
    }
  }

  /// The demo has no dashboard, so its pages show a notice instead. iOS
  /// would give a dashboard link back to this app, so it goes `onWeb`.
  private func show(_ url: URL?) {
    drawerOpen = false
    guard let url else { return }
    if app.server.isDemoPage(url) {
      demoWebNotice = true
    } else {
      UIApplication.shared.open(app.server.dashboardPath(of: url) == nil ? url : url.onWeb)
    }
  }

  /// Start over after sign-out.
  public func reset() {
    path = []
    drawerOpen = false
    demoWebNotice = false
    changelogOpen = false
    dictating = false
    voiceOnboarding = false
  }
}
