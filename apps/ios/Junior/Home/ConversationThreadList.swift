import JuniorKit
import SwiftUI

// The first level lines up with the card's title (12pt padding, 32pt tile,
// 12pt gap); each deeper level steps in 16pt, as `DEPTH_INDENT` does.
private let threadIndentBase: CGFloat = 56
private let threadIndentStep: CGFloat = 16
private let threadIndicatorWidth: CGFloat = 14

/// The Threads under one home card (`ConversationSidebarThreadRow.tsx`): a
/// status indicator, the title, and the time, indented by depth, then "+N
/// more" for the Threads that the server left out and "Show N more" when the
/// card collapses some.
struct ConversationThreadList: View {
  let threads: ThreadRows
  let expanded: Bool
  let onToggle: () -> Void

  var body: some View {
    VStack(spacing: 2) {
      ForEach(threads.rows) { ThreadRowView(row: $0) }
      if threads.omittedCount > 0 {
        Text("+\(threads.omittedCount) more")
          .type(.xs)
          .foregroundStyle(Tokens.textFaint)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.leading, threadIndentBase + threadIndicatorWidth + 8)
          .padding(.vertical, 4)
      }
      if threads.collapsible && (expanded || threads.hiddenCount > 0) {
        Button(action: onToggle) {
          HStack(spacing: 8) {
            Icon("chevron-right", size: 14)
              .rotationEffect(.degrees(expanded ? 90 : 0))
            Text(expanded ? "Show fewer" : "Show \(threads.hiddenCount) more").type(.xs)
            Spacer(minLength: 0)
          }
          .foregroundStyle(Tokens.textFaint)
          .padding(.leading, threadIndentBase)
          .padding(.trailing, 12)
          .padding(.vertical, 4)
          .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(pressedFill: Tokens.fillSoft))
        .accessibilityValue(expanded ? "Expanded" : "Collapsed")
      }
    }
    .padding(.bottom, 6)
  }
}

private struct ThreadRowView: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  let row: ThreadRow

  private var conversation: MCPConversation { row.conversation }
  private var route: Route { .conversation(conversation.conversationId) }
  private var selected: Bool { window.path.first == route }

  var body: some View {
    Button {
      window.path = [route]
    } label: {
      HStack(spacing: 8) {
        statusIcon
        Text(conversation.title)
          .type(.sm, selected ? .medium : .regular)
          .foregroundStyle(selected ? Tokens.text : Tokens.textMuted)
          .lineLimit(1)
          .frame(maxWidth: .infinity, alignment: .leading)
        trailing
      }
      .padding(.leading, threadIndentBase + CGFloat(row.indent) * threadIndentStep)
      .padding(.trailing, 12)
      .padding(.vertical, 4)
      .background(selected ? Tokens.surfaceActive : .clear, in: RoundedRectangle(cornerRadius: 6))
      .contentShape(Rectangle())
    }
    .buttonStyle(PressableStyle(radius: 6, pressedFill: Tokens.fillSoft))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityText)
    .accessibilityAddTraits(.isButton)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityAction { window.path = [route] }
  }

  private var accessibilityText: String {
    var parts = [conversation.title, "Thread"]
    if let state = stateLabel { parts.append(state) }
    if !conversation.turnActive, let date = conversation.lastSeenAt.date { parts.append(app.clock.activityDay(date)) }
    return parts.joined(separator: ", ")
  }

  // Like the web's `statusIndicatorState`, a row shows its tree's roll-up,
  // and idle, done, stopped, and archived rows show none.
  private var stateLabel: String? {
    guard conversation.archivedAt == nil else { return nil }
    switch conversation.treeState {
    case .needsInput: return "Needs input"
    case .failed: return "Failed"
    case .working: return "Working"
    default: return nil
    }
  }

  /// The home card's state icons, in a fixed slot so titles line up.
  @ViewBuilder private var statusIcon: some View {
    Group {
      if stateLabel == nil {
        Color.clear
      } else if conversation.treeState == .working {
        Spinner(size: 12).foregroundStyle(Tokens.textMuted)
      } else if conversation.treeState == .failed {
        Icon("circle-x", size: 12, stroke: 2.2).foregroundStyle(Color.palette(.rose, 400))
      } else {
        Icon("circle-question-mark", size: 12, stroke: 2.2).foregroundStyle(Tokens.accent)
      }
    }
    .frame(width: threadIndicatorWidth, height: threadIndicatorWidth)
  }

  /// A running Thread shows no time, as the web's row does.
  @ViewBuilder private var trailing: some View {
    if !conversation.turnActive, let date = conversation.lastSeenAt.date {
      Text(app.clock.activityDay(date)).type(.xs).monospacedDigit().foregroundStyle(Tokens.textFaint)
    }
  }
}
