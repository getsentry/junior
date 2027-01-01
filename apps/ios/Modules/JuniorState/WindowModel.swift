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
  public var place: Place = .threads
  public var path: [Route] = []
  public var drawerOpen = false
  /// A demo link to a dashboard page was opened.
  public var demoWebNotice = false
  /// Focus the home search field ("Go to thread").
  public var focusSearch = false
  /// Open the Thread's details on arrival (`?details=1`).
  public var openDetails = false
  /// Open the rename prompt on arrival (`?rename=1`).
  public var openRename = false
  /// The changelog sheet, which the drawer opens.
  public var changelogOpen = false
  /// The Settings sheet, which the drawer opens.
  public var settingsOpen = false
  /// The sheet that starts a Thread by voice.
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
    case "conversations" where parts.count > 1 && parts[1] != "new":
      place = .threads
      path = [.thread(ThreadID(rawValue: parts[1]))]
    case "inbox":
      place = .inbox
      path = item.map { [.inboxItem(InboxItemID(rawValue: $0))] } ?? []
    case "automations" where parts.count > 1 && !["list", "runs"].contains(parts[1]):
      place = .automations
      path = [.automation(AutomationID(rawValue: parts[1]))]
    case "automations":
      place = .automations
      path = []
    case "settings":
      settingsOpen = true
    default:
      place = .threads
      path = []
    }
    // `?drawer=1` opens the navigation drawer over the page (screenshots).
    drawerOpen = components.queryItems?.contains { $0.name == "drawer" } == true
    openDetails = components.queryItems?.contains { $0.name == "details" } == true
    openRename = components.queryItems?.contains { $0.name == "rename" } == true
    // `?changelog=1` opens the full changelog (screenshots).
    changelogOpen = components.queryItems?.contains { $0.name == "changelog" } == true
  }

  /// Open a universal link: a page of this server's dashboard here, and a
  /// link to another server in the default browser.
  public func open(webpageURL url: URL) {
    if let path = app.server.dashboardPath(of: url) {
      open(dashboardPath: path)
    } else {
      show(url)
    }
  }

  public func openThread(_ id: ThreadID, in place: Place) {
    self.place = place
    path = [.thread(id)]
    drawerOpen = false
  }

  /// Show the place's root at once, under the drawer, then slide the drawer
  /// away over it.
  public func go(_ place: Place) {
    var instant = Transaction()
    instant.disablesAnimations = true
    withTransaction(instant) {
      self.place = place
      path = []
    }
    withAnimation(.snappy(duration: 0.25)) { drawerOpen = false }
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

  /// The demo has no dashboard, so its pages show a notice instead.
  private func show(_ url: URL?) {
    drawerOpen = false
    guard let url else { return }
    if app.server.isDemoPage(url) {
      demoWebNotice = true
    } else {
      UIApplication.shared.open(url)
    }
  }

  /// Start over after sign-out.
  public func reset() {
    place = .threads
    path = []
    drawerOpen = false
    demoWebNotice = false
    changelogOpen = false
    settingsOpen = false
    dictating = false
    voiceOnboarding = false
  }
}
