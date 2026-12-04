import SwiftUI

/// Outline tag (`ConversationContextTags`): 24pt, radius 6, `border`. It
/// hugs its content up to `maxWidth`, then truncates.
struct TagChip<Leading: View>: View {
  let label: String
  var detail: String?
  var maxWidth: CGFloat = 160
  /// Shows the outbound mark when the tag opens a link.
  var outbound = false
  @ViewBuilder var icon: Leading

  var body: some View {
    CappedWidth(width: maxWidth) {
      HStack(spacing: 4) {
        icon
        (Text(label).font(.dashboard(.xxs, .medium)).foregroundStyle(Tokens.textMuted)
          + Text(detail.map { " \($0)" } ?? "").font(.dashboard(.xxs)).foregroundStyle(Tokens.text))
          .lineLimit(1)
          .truncationMode(.tail)
        if outbound {
          Icon("external-link", size: 9.6).foregroundStyle(Tokens.textMuted).opacity(0.6)
        }
      }
      .padding(.horizontal, 6)
      .frame(minHeight: 24)
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.border))
    }
  }
}
