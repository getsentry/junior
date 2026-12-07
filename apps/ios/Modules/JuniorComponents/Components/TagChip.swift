import SwiftUI

/// Outline tag (`ConversationContextTags`): 24pt, radius 6, `border`. It
/// hugs its content up to `maxWidth`, then truncates.
public struct TagChip<Leading: View>: View {
  public let label: String
  public var detail: String?
  public var maxWidth: CGFloat = 160
  /// Shows the outbound mark when the tag opens a link.
  public var outbound = false
  @ViewBuilder public var icon: Leading

  public init(
    label: String, detail: String? = nil, maxWidth: CGFloat = 160, outbound: Bool = false, @ViewBuilder icon: () -> Leading
  ) {
    self.label = label
    self.detail = detail
    self.maxWidth = maxWidth
    self.outbound = outbound
    self.icon = icon()
  }

  public var body: some View {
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
