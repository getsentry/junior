import JuniorKit
import SwiftUI

/// A pushed screen. Paths mirror the dashboard routes they render.
public enum Route: Hashable {
  case thread(ThreadID)
  case inboxItem(InboxItemID)
  case automation(AutomationID)
  case space(Space)
}
