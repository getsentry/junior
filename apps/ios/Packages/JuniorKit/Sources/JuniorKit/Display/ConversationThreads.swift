import Foundation

/// One Thread row under a home row, with its depth under the root.
public struct ThreadRow: Identifiable, Equatable, Sendable {
  public var conversation: MCPConversation
  /// 0 for a Thread directly under the root.
  public var depth: Int

  public var id: String { conversation.conversationId }

  /// Indent steps. Deep trees stop stepping in, so titles keep their width,
  /// as the dashboard's `DEPTH_INDENT` does.
  public var indent: Int { min(depth, 2) }
}

/// The Thread rows that show under one root, and its "Show N more" toggle.
public struct ThreadRows: Equatable, Sendable {
  public var rows: [ThreadRow]
  /// The root has more direct Threads than show while collapsed.
  public var collapsible: Bool
  /// Rows that the collapsed list leaves out, nested ones included.
  public var hiddenCount: Int
  /// Threads that the server left out. It shows only once every loaded
  /// Thread shows.
  public var omittedCount: Int
}

/// Direct Threads that show under a root before "Show N more".
let collapsedThreadLimit = 3

/// Pick the Threads that show under one root, like the dashboard's
/// `sidebarThreads.ts`: attention order at each level, depth first. A
/// collapsed root shows its first direct Threads in that order, plus the
/// direct Thread that holds the open one. A nested Thread shows only under
/// its shown parent, so a row never sits under an unrelated Thread.
public func threadRows(_ root: MCPConversation, expanded: Bool, selectedId: String? = nil) -> ThreadRows {
  let direct = attentionOrder(root.threads ?? [])
  let all = flatten(direct, depth: 0)
  let collapsible = direct.count > collapsedThreadLimit
  let omitted = root.omittedThreadCount ?? 0
  guard collapsible, !expanded else {
    return ThreadRows(rows: all, collapsible: collapsible, hiddenCount: 0, omittedCount: omitted)
  }
  var shownIds = Set(direct.prefix(collapsedThreadLimit).map(\.conversationId))
  if let selectedId, let open = direct.first(where: { holds($0, selectedId) }) {
    shownIds.insert(open.conversationId)
  }
  let shown = flatten(direct.filter { shownIds.contains($0.conversationId) }, depth: 0)
  let hidden = all.count - shown.count
  return ThreadRows(rows: shown, collapsible: true, hiddenCount: hidden, omittedCount: hidden == 0 ? omitted : 0)
}

/// The dashboard's `attentionOrder`: rows that need a person, then working,
/// then watching, then the rest, each group newest first. Ties keep the
/// server's order, as the web's stable sort does.
private func attentionOrder(_ rows: [MCPConversation]) -> [MCPConversation] {
  rows.enumerated()
    .map { (offset: $0.offset, row: $0.element, rank: attentionRank($0.element)) }
    .sorted { lhs, rhs in
      if lhs.rank != rhs.rank { return lhs.rank < rhs.rank }
      let l = lhs.row.lastSeenAt.date ?? .distantPast
      let r = rhs.row.lastSeenAt.date ?? .distantPast
      return l != r ? l > r : lhs.offset < rhs.offset
    }
    .map(\.row)
}

private func attentionRank(_ row: MCPConversation) -> Int {
  if row.archivedAt == nil {
    switch row.treeState {
    case .needsInput, .failed: return 0
    case .working: return 1
    default: break
    }
  }
  return row.watching ? 2 : 3
}

private func holds(_ conversation: MCPConversation, _ id: String) -> Bool {
  conversation.conversationId == id || (conversation.threads ?? []).contains { holds($0, id) }
}

private func flatten(_ threads: [MCPConversation], depth: Int) -> [ThreadRow] {
  threads.flatMap {
    [ThreadRow(conversation: $0, depth: depth)] + flatten(attentionOrder($0.threads ?? []), depth: depth + 1)
  }
}
