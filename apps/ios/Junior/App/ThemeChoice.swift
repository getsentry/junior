import SwiftUI

/// Theme the app shows: the saved choice, or the system appearance.
enum ThemeChoice: String, CaseIterable {
  case system, light, dark

  var colorScheme: ColorScheme? {
    switch self {
    case .system: nil
    case .light: .light
    case .dark: .dark
    }
  }
}
