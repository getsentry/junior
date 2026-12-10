import SwiftUI
import UIKit

/// Dashboard design tokens, mirrored from
/// `packages/junior-dashboard/src/tailwind.css`. Views use these roles, never
/// literal colors, so both themes stay in step with the web dashboard.
public enum Tokens {
  public static let bg = dynamic(dark: 0x060607, light: 0xFFFFFF)
  public static let bgElevated = dynamic(dark: 0x09090B, light: 0xFFFFFF)
  public static let surfacePanel = dynamic(dark: 0x0C0C0E, light: 0xF9F9FA)
  public static let surfaceActive = dynamic(dark: 0x1C1C20, light: 0xE9E9EC)
  public static let surfaceRaised = dynamic(dark: 0x101013, light: 0xFFFFFF)
  static let surfaceHover = dynamic(dark: 0x17171A, light: 0xF1F1F3)
  static let control = dynamic(dark: 0x121215, light: 0xFFFFFF)
  static let ink = dynamic(dark: 0x000000, light: 0xFFFFFF)

  public static let text = dynamic(dark: 0xF4F4F5, light: 0x18181B)
  public static let textMuted = dynamic(dark: 0xA1A1AA, light: 0x52525B)
  public static let textSubtle = dynamic(dark: 0xC4C4CC, light: 0x3F3F46)
  public static let textFaint = dynamic(dark: 0x8A8A93, light: 0x71717A)
  public static let textSolid = dynamic(dark: 0xFFFFFF, light: 0x09090B)
  static let textInverse = dynamic(dark: 0x000000, light: 0xFFFFFF)

  public static let accent = dynamic(dark: 0xBEAAFF, light: 0x7553FF)
  public static let accentText = dynamic(dark: 0xDDD3FF, light: 0x5B3BD9)
  public static let focus = accent
  /// The status indicator's amber dot: it waits on the viewer.
  static let needsYou = dynamic(dark: 0xF6B62B, light: 0xE39B00)
  /// The status indicator's red dot: a Turn failed.
  static let failed = dynamic(dark: 0xF87171, light: 0xDC2626)

  public static let borderSubtle = hairline(dark: 0.06, light: 0.06)
  public static let border = hairline(dark: 0.08, light: 0.09)
  static let borderStrong = hairline(dark: 0.10, light: 0.11)
  public static let borderEmphasis = hairline(dark: 0.15, light: 0.16)
  static let borderInteractive = hairline(dark: 0.25, light: 0.26)
  static let borderHeavy = hairline(dark: 0.30, light: 0.32)

  static let fillFaint = hairline(dark: 0.02, light: 0.02)
  public static let fillSoft = hairline(dark: 0.035, light: 0.035)
  public static let fillHover = hairline(dark: 0.06, light: 0.05)
  static let fillStrong = hairline(dark: 0.10, light: 0.08)

  static let overlaySoft = dynamicRGBA(dark: (0, 0.2), light: (0, 0.06))
  public static let overlay = dynamicRGBA(dark: (0, 0.55), light: (0, 0.35))

  /// Browser chrome color for each theme (`DASHBOARD_THEME_COLORS`).
  static let chrome = dynamic(dark: 0x000000, light: 0xFFFFFF)

  /// Hairlines are white on the dark canvas and black on the light one.
  private static func hairline(dark: Double, light: Double) -> Color {
    dynamicRGBA(dark: (1, dark), light: (0, light))
  }

  private static func dynamicRGBA(
    dark: (white: CGFloat, alpha: Double),
    light: (white: CGFloat, alpha: Double)
  ) -> Color {
    Color(
      uiColor: UIColor { traits in
        let value = traits.userInterfaceStyle == .light ? light : dark
        return UIColor(white: value.white, alpha: value.alpha)
      })
  }

  static func dynamic(dark: UInt32, light: UInt32) -> Color {
    Color(
      uiColor: UIColor { traits in
        UIColor(hex: traits.userInterfaceStyle == .light ? light : dark)
      })
  }
}

extension Color {
  /// A Tailwind palette color with the dashboard's light-theme mirror applied.
  public static func palette(_ hue: Hue, _ shade: Int) -> Color {
    let dark = hue.shades[shade] ?? 0xFF00FF
    let mirror = [50: 950, 100: 900, 200: 800, 300: 700, 400: 600]
    let light =
      hue.mirrorsInLight ? hue.shades[mirror[shade] ?? shade] ?? dark : dark
    return Tokens.dynamic(dark: dark, light: light)
  }
}

extension UIColor {
  public convenience init(hex: UInt32, alpha: CGFloat = 1) {
    self.init(
      red: CGFloat((hex >> 16) & 0xFF) / 255,
      green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255,
      alpha: alpha)
  }
}
