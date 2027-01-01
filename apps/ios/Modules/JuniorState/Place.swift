import JuniorKit
import SwiftUI

/// The primary places, as the dashboard's primary nav names them, and each
/// Space.
public enum Place: Hashable {
  case threads, inbox, automations
  case space(Space)
}
