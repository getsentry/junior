import Foundation

/// What the Inbox shows, in tab order (`inboxFilters.tsx`): one type of ask,
/// the asks of your pinned Threads, or everything.
public enum InboxFilter: Sendable, Hashable, CaseIterable {
  case other, prs, decisions, todos, pinned, all

  /// The type of an item. Each item has one.
  public static func askType(of item: InboxItem) -> InboxFilter {
    if item.isCodeChange { return .prs }
    if item.question != nil { return .decisions }
    return item.isTodo ? .todos : .other
  }

  public func includes(_ item: InboxItem, pinned: Set<ThreadID>) -> Bool {
    switch self {
    case .all: true
    case .pinned: item.rootThreadId.map(pinned.contains) ?? false
    default: Self.askType(of: item) == self
    }
  }

  /// How many items of each type wait on you. The types add up to `all`.
  /// `items` lists what waits on you first, so when it ends with such an item
  /// and has more pages, the counts are not known yet and this is empty.
  public static func counts(of items: [InboxItem], hasMore: Bool) -> [InboxFilter: Int] {
    if hasMore, items.last?.needsViewer != false { return [:] }
    let waiting = items.filter(\.needsViewer)
    var counts: [InboxFilter: Int] = [.other: 0, .prs: 0, .decisions: 0, .todos: 0, .all: waiting.count]
    for item in waiting { counts[askType(of: item), default: 0] += 1 }
    return counts
  }

  /// The tabs to show: a type with nothing waiting hides, unless it is selected.
  public static func shown(selected: InboxFilter, counts: [InboxFilter: Int]) -> [InboxFilter] {
    allCases.filter { $0 == .all || $0 == selected || counts[$0] != 0 }
  }
}
