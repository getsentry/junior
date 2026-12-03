import JuniorAutomations
import JuniorComponents
import JuniorConversations
import JuniorInbox
import JuniorSettings
import JuniorState
import SwiftUI

/// The screen for a route, pushed or open beside the list.
struct RouteScreen: View {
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
    .environment(\.splitColumn, column)
    // A deep link opens with a pushed screen and never shows the root.
    .background(SwipeBackEnabler().frame(width: 0, height: 0))
  }
}
