import JuniorAutomations
import JuniorComponents
import JuniorConversations
import JuniorInbox
import JuniorSettings
import JuniorState
import Sentry
import SwiftUI

/// The screen for a route, pushed or open beside the list.
struct RouteScreen: View {
  @Environment(\.verticalBarEdge) private var verticalBarEdge
  let route: Route
  var column: SplitColumn?

  var body: some View {
    Group {
      switch route {
      case .conversation(let id): ConversationScreen(conversationId: id)
      case .inboxItem(let id): InboxItemScreen(itemId: id)
      case .automation(let id): AutomationScreen(automationId: id)
      case .settings: SettingsScreen()
      }
    }
    .sentryTrace(screenName)
    .environment(\.splitColumn, column)
    .environment(\.showsSystemBack, showsSystemBack)
    // With vertical bars, the system Back replaces the header's. Its item
    // shows in the vertical bar, but the empty bar still takes the top inset,
    // so the header goes up into it.
    .ignoresSafeArea(.container, edges: showsSystemBack ? .top : [])
    // Each screen draws its own header, so the bar shows only for the system
    // Back in a vertical bar. Here, outside a screen's `.inspector`, so a push
    // does not show the system bar and its Back.
    .toolbar(showsSystemBack ? .visible : .hidden, for: .navigationBar)
    .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
    // A deep link opens with a pushed screen and never shows the root.
    .background(SwipeBackEnabler().frame(width: 0, height: 0))
  }

  /// The name of the screen's load transaction in Sentry.
  private var screenName: String {
    switch route {
    case .conversation: "Conversation"
    case .inboxItem: "Inbox item"
    case .automation: "Automation"
    case .settings: "Settings"
    }
  }

  /// Every route but Settings, a drawer place, has a Back header.
  private var showsSystemBack: Bool {
    if case .settings = route { return false }
    return verticalBarEdge != nil && column != .detailRoot
  }
}
