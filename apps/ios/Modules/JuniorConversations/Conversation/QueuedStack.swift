import JuniorComponents
import JuniorKit
import SwiftUI

/// Messages that wait for a Turn (`PendingMailboxStack.tsx`), with Cancel.
/// More than five collapse behind one row.
struct QueuedStack: View {
  let messages: [PendingMessage]
  let onCancel: () -> Void
  @State private var expanded = false

  var body: some View {
    if !messages.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 6) {
          if messages.count > 5 {
            Button {
              withAnimation(.snappy(duration: 0.2)) { expanded.toggle() }
            } label: {
              HStack(spacing: 6) {
                Icon("chevron-right", size: 14).rotationEffect(.degrees(expanded ? 90 : 0))
                Text(expanded ? "Show fewer queued messages" : "\(messages.count) queued messages")
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
          } else {
            Text(messages.count == 1 ? "1 queued message" : "\(messages.count) queued messages")
          }
          Spacer()
          Button("Cancel", action: onCancel)
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel queued messages")
        }
        .type(.xs, .medium)
        .foregroundStyle(Color.palette(.amber, 100).opacity(0.8))
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        if messages.count <= 5 || expanded {
          ForEach(messages) { message in
            HStack(spacing: 8) {
              Avatar(kind: .person(message.author, photo: message.authorAvatarUrl))
              Text(message.text)
                .type(.sm)
                .foregroundStyle(Tokens.textSubtle)
                .lineLimit(1)
              Spacer(minLength: 0)
              Icon(message.delivery == "interrupt" ? "zap" : "clock-3", size: 13).foregroundStyle(Tokens.textMuted)
                .accessibilityLabel(message.delivery == "interrupt" ? "Joins the running turn" : "Queued")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
          }
        }
      }
      .background(
        Color.palette(.amber, 300).opacity(0.055),
        in: UnevenRoundedRectangle(topLeadingRadius: 8, topTrailingRadius: 8)
      )
      .padding(.horizontal, 16)
    }
  }
}
