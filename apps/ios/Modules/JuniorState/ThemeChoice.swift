import SwiftUI

/// Theme the app shows: the saved choice, or the system appearance.
public enum ThemeChoice: String, CaseIterable {
  case system, light, dark

  public var colorScheme: ColorScheme? {
    switch self {
    case .system: nil
    case .light: .light
    case .dark: .dark
    }
  }
}
