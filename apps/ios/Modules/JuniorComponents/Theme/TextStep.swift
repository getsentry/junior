import SwiftUI
import UIKit

/// The dashboard type scale (`--text-2xs` … `--text-4xl`) with its line
/// heights. Sizes scale with Dynamic Type from these defaults.
public enum TextStep {
  case xxs, xs, sm, base, lg, xl, xxl, xxxl, xxxxl

  public var size: CGFloat {
    switch self {
    case .xxs: 12
    case .xs: 13
    case .sm: 14
    case .base: 16
    case .lg: 18
    case .xl: 20
    case .xxl: 24
    case .xxxl: 30
    case .xxxxl: 36
    }
  }

  public var lineHeight: CGFloat {
    switch self {
    case .xxs, .xs: 1.15
    case .sm: 1.35
    case .base: 1.5
    case .lg: 1.35
    case .xl: 1.3
    case .xxl: 1.25
    case .xxxl: 1.2
    case .xxxxl: 1.15
    }
  }

  var textStyle: UIFont.TextStyle {
    switch self {
    case .xxs: .caption2
    case .xs: .caption1
    case .sm: .footnote
    case .base: .body
    case .lg: .title3
    case .xl: .title3
    case .xxl: .title2
    case .xxxl: .title1
    case .xxxxl: .largeTitle
    }
  }
}
