import SwiftUI
import UIKit

enum Typography {
  /// Inter's and Outfit's default line box, used to turn CSS line heights into
  /// SwiftUI line spacing.
  static func naturalLineHeight(_ family: Family) -> CGFloat {
    switch family {
    case .sans: 1.21
    case .display: 1.26
    case .mono: 1.19
    }
  }

  static func uiFont(_ family: Family, _ step: TextStep, weight: UIFont.Weight) -> UIFont {
    let base = rawFont(family, size: step.size, weight: weight)
    return UIFontMetrics(forTextStyle: step.textStyle).scaledFont(for: base)
  }

  static func rawFont(_ family: Family, size: CGFloat, weight: UIFont.Weight) -> UIFont {
    switch family {
    case .mono:
      return UIFont.monospacedSystemFont(ofSize: size, weight: weight)
    case .sans, .display:
      let name = family == .sans ? "Inter-Regular" : "Outfit-Thin"
      let wght = cssWeight(weight)
      let descriptor = UIFontDescriptor(fontAttributes: [
        .name: name,
        kCTFontVariationAttribute as UIFontDescriptor.AttributeName: [
          // OpenType 'wght' axis tag.
          0x7767_6874: wght
        ],
      ])
      return UIFont(descriptor: descriptor, size: size)
    }
  }

  private static func cssWeight(_ weight: UIFont.Weight) -> CGFloat {
    switch weight {
    case .ultraLight: 200
    case .thin: 100
    case .light: 300
    case .medium: 500
    case .semibold: 600
    case .bold: 700
    case .heavy: 800
    case .black: 900
    default: 400
    }
  }
}

extension View {
  /// Apply one step of the dashboard type scale, with its CSS line height.
  /// `lineHeight` overrides the step's ratio, like `leading-none` (1) or
  /// `leading-relaxed` (1.625).
  public func type(
    _ step: TextStep,
    _ weight: UIFont.Weight = .regular,
    family: Family = .sans,
    lineHeight: CGFloat? = nil
  ) -> some View {
    modifier(TypeStyle(family: family, step: step, weight: weight, lineHeight: lineHeight))
  }
}

extension Font {
  /// A dashboard font without line-height handling, for inline runs.
  public static func dashboard(_ step: TextStep, _ weight: UIFont.Weight = .regular, family: Family = .sans) -> Font {
    Font(Typography.uiFont(family, step, weight: weight))
  }
}
