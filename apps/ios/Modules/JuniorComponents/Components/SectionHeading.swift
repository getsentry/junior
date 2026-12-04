import SwiftUI

/// Sticky-style section heading with a disclosure chevron
/// (`ConversationSectionHeading.tsx`). The count shows only while collapsed.
public struct SectionHeading: View {
  public let title: String
  public let count: Int
  @Binding public var collapsed: Bool

  public init(title: String, count: Int, collapsed: Binding<Bool>) {
    self.title = title
    self.count = count
    self._collapsed = collapsed
  }

  public var body: some View {
    Button {
      withAnimation(.snappy(duration: 0.2)) { collapsed.toggle() }
    } label: {
      HStack(spacing: 8) {
        Icon("chevron-right", size: 12)
          .rotationEffect(.degrees(collapsed ? 0 : 90))
          .frame(width: 14)
        Text(title)
          .type(.xs, .medium)
          .foregroundStyle(Tokens.textMuted)
        if collapsed {
          Text("\(count)")
            .type(.xs)
            .monospacedDigit()
            .foregroundStyle(Tokens.textFaint)
        }
        Spacer(minLength: 0)
      }
      .foregroundStyle(Tokens.textMuted)
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .padding(.horizontal, -4)
    .accessibilityLabel("\(title), \(count) \(count == 1 ? "item" : "items")")
    .accessibilityValue(collapsed ? "Collapsed" : "Expanded")
    .accessibilityAddTraits(.isHeader)
  }
}
