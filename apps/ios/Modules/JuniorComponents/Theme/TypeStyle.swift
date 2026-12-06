import SwiftUI
import UIKit

struct TypeStyle: ViewModifier {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  let family: Family
  let step: TextStep
  let weight: UIFont.Weight
  let lineHeight: CGFloat?

  func body(content: Content) -> some View {
    let font = Typography.uiFont(family, step, weight: weight)
    let target = font.pointSize * (lineHeight ?? step.lineHeight)
    let natural = font.pointSize * Typography.naturalLineHeight(family)
    // Half the leading goes above the first line and below the last, as in
    // CSS. A line height under the font's own (`leading-none`) pulls the box
    // in; line spacing cannot go below zero.
    let extra = target - natural
    return
      content
      .font(Font(font))
      .lineSpacing(max(0, extra))
      .padding(.vertical, extra / 2)
  }
}
