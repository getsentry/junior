import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

struct InboxRow: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  let item: InboxItem

  var body: some View {
    Button {
      window.path = [.inboxItem(item.id)]
    } label: {
      HStack(alignment: .top, spacing: 8) {
        Dot(color: item.kind == "notice" ? Tokens.textFaint : Tokens.accent, size: 8)
          .frame(width: 14)
          .padding(.top, 6)
        VStack(alignment: .leading, spacing: 4) {
          Text(item.title)
            .type(.sm, .medium)
            .foregroundStyle(Tokens.text)
            .lineLimit(1)
          Text(subtitle)
            .type(.xs)
            .foregroundStyle(Tokens.textMuted)
            .lineLimit(1)
        }
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(selected ? Tokens.fillHover : .clear)
      .contentShape(Rectangle())
    }
    .buttonStyle(PressableStyle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityIdentifier("inbox-row")
  }

  /// Open beside the list.
  private var selected: Bool { window.path.first == .inboxItem(item.id) }

  private var subtitle: String {
    // The dashboard names an action without a question by its source, such
    // as "To do for you". MCP does not send the source, so the row names none.
    var parts: [String] = item.kind == "notice" ? ["Notice"] : item.question == nil ? [] : ["Question"]
    if let subject = item.subject?.title { parts.append(subject) }
    if let date = item.createdAt.date { parts.append(app.clock.relative(date)) }
    return parts.joined(separator: " · ")
  }
}
