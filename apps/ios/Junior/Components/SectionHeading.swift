import SwiftUI

/// Sticky-style section heading with a disclosure chevron
/// (`ConversationSectionHeading.tsx`). The count shows only while collapsed.
struct SectionHeading: View {
  let title: String
  let count: Int
  @Binding var collapsed: Bool

  var body: some View {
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
