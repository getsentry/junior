import SwiftUI

/// A pushed screen. Paths mirror the dashboard routes they render.
public enum Route: Hashable {
  case conversation(String)
  case inboxItem(String)
  case automation(String)
  case settings
}
