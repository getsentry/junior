import SwiftUI

/// Underlined tab strip (`SegmentedNav` with `fill`).
struct SegmentedTabs<Tab: Hashable>: View {
  let tabs: [(Tab, String)]
  @Binding var selection: Tab

  var body: some View {
    HStack(spacing: 20) {
      ForEach(tabs, id: \.0) { tab, label in
        Button {
          selection = tab
        } label: {
          Text(label)
            .type(.sm, .medium)
            .foregroundStyle(selection == tab ? Tokens.text : Tokens.textMuted)
            .frame(maxWidth: .infinity)
            .frame(height: 40)
            .overlay(alignment: .bottom) {
              if selection == tab {
                Rectangle().fill(Tokens.textSolid).frame(height: 2)
              }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selection == tab ? [.isSelected, .isButton] : .isButton)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .hairline(.bottom)
  }
}
