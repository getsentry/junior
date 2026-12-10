import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// One home card (`ConversationHomeList.tsx`): title, state, time, and where
/// the Conversation lives, then its Threads.
struct ConversationCard: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  let row: MCPConversation
  let threadsExpanded: Bool
  let onArchive: () -> Void
  let onPin: () -> Void
  let onRename: () -> Void
  let onToggleThreads: () -> Void

  var body: some View {
    let threads = threadRows(row, expanded: threadsExpanded, selectedId: openId)
    VStack(spacing: 0) {
      card
      if !threads.rows.isEmpty {
        ConversationThreadList(threads: threads, expanded: threadsExpanded, onToggle: onToggleThreads)
      }
    }
    .listCard(selected: window.path.first == route)
  }

  private var openId: String? {
    guard case .conversation(let id)? = window.path.first else { return nil }
    return id
  }

  private var card: some View {
    Button {
      window.path = [route]
    } label: {
      // A card with only a title centers it against the tile, as the web's
      // stretched column does.
      HStack(alignment: hasBody ? .top : .center, spacing: 12) {
        tile
        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: 12) {
            Text(row.title)
              .type(.sm, .medium, family: .display)
              .foregroundStyle(Tokens.text)
              .lineLimit(1)
              .frame(minHeight: 24)
              .frame(maxWidth: .infinity, alignment: .leading)
            trailing
          }
          tags
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .contentShape(RoundedRectangle(cornerRadius: 8))
    }
    .buttonStyle(PressableStyle(pressedFill: Tokens.fillSoft, scale: 0.99))
    .contextMenu {
      Button(
        row.pinnedAt == nil ? "Pin" : "Unpin", systemImage: row.pinnedAt == nil ? "pin" : "pin.slash", action: onPin)
      Button("Rename", systemImage: "pencil", action: onRename)
      Button(row.archivedAt == nil ? "Archive" : "Restore", systemImage: "archivebox", action: onArchive)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityText)
    .accessibilityAddTraits(.isButton)
    .accessibilityAddTraits(window.path.first == route ? .isSelected : [])
    .accessibilityAction { window.path = [route] }
    .accessibilityAction(named: row.pinnedAt == nil ? "Pin" : "Unpin", onPin)
    .accessibilityAction(named: "Rename", onRename)
    .accessibilityAction(named: row.archivedAt == nil ? "Archive" : "Restore", onArchive)
  }

  /// A short spoken summary: title, state, and time.
  private var accessibilityText: String {
    var parts = [row.title]
    if row.pinnedAt != nil { parts.append("Pinned") }
    if let state = stateLabel { parts.append(state) }
    if let date = row.lastSeenAt.date { parts.append(app.clock.activityDay(date)) }
    if let location { parts.append(location) }
    return parts.joined(separator: ", ")
  }

  // Like the web's Conversation rows, a row shows the roll-up of its tree,
  // so a working child agent also counts.
  private var stateLabel: String? {
    switch row.treeState {
    case .needsInput: return "Needs input"
    case .failed: return "Failed"
    case .working: return "Working"
    default: return nil
    }
  }

  private var location: String? {
    guard let label = row.locationLabel, label != row.title else { return nil }
    return label
  }

  private var hasBody: Bool { stateLabel != nil || location != nil }

  private var route: Route { .conversation(row.conversationId) }

  private var tile: some View {
    Icon(row.surface == "scheduler" ? "clock" : "message-square", size: 15)
      .foregroundStyle(Tokens.textMuted)
      .frame(width: 32, height: 32)
      .background(Tokens.surfacePanel, in: RoundedRectangle(cornerRadius: 6))
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderSubtle))
      .padding(.top, hasBody ? 2 : 0)
  }

  @ViewBuilder private var trailing: some View {
    if let date = row.lastSeenAt.date {
      Text(app.clock.activityDay(date))
        .type(.xs)
        .monospacedDigit()
        .foregroundStyle(Tokens.textMuted)
        .lineLimit(1)
        .fixedSize()
        .frame(minWidth: 56, alignment: .trailing)
    }
    Button(action: onArchive) {
      Icon(row.archivedAt == nil ? "archive" : "archive-restore", size: 15)
        .foregroundStyle(Tokens.textMuted)
        .padding(8)
        .hitArea()
    }
    .buttonStyle(.plain)
    .padding(-8)
    .accessibilityLabel(row.archivedAt == nil ? "Archive" : "Restore")
  }

  // The state sits in a tag next to the location, so the title line keeps
  // its room and the time never wraps.
  @ViewBuilder private var tags: some View {
    if hasBody {
      HStack(spacing: 6) {
        if let stateLabel {
          TagChip(label: stateLabel) { StatusIndicator(state: row.treeState) }
            .layoutPriority(1)
        }
        if let location {
          TagChip(label: location, outbound: row.locationUrl != nil) {
            if row.surface == "slack" {
              PathIcon.slack(size: 12).foregroundStyle(Tokens.textMuted)
            } else {
              Icon("clock", size: 12).foregroundStyle(Tokens.textMuted)
            }
          }
        }
      }
      .padding(.top, 4)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}
