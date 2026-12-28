import JuniorKit
import JuniorState
import SwiftUI

/// Shared Inbox data (`searchInboxItems`): open Inbox items, a page at a time.
@MainActor
@Observable
public final class InboxModel {
  var items: [InboxItem] = []
  /// `nextCursor` of the last page read: more items match.
  var nextCursor: InboxCursor?
  var loading = false
  var error: JuniorAPIError?
  var moreFailed = false
  var query = ""
  var filter = InboxFilter.all
  /// Your pinned Threads, once the Pinned filter read them.
  private(set) var pinnedThreadIds: Set<ThreadID>?
  private(set) var pinsFailed = false

  private var loadingMore = false
  private var startedLoads = 0
  private var appliedLoad = 0
  /// Items that the pages read so far returned, before the open filter.
  private var read = 0
  private var readQuery = ""

  var searching: Bool { !trimmedQuery.isEmpty }
  private var trimmedQuery: String { String(query.trimmingCharacters(in: .whitespaces).prefix(200)) }

  public init() {}

  /// Load the list again, as far down as the reader has scrolled, so a
  /// refresh does not drop the pages below. Out-of-order responses (an
  /// older search) are dropped.
  func load(_ app: AppModel) async {
    startedLoads += 1
    let ticket = startedLoads
    loading = items.isEmpty
    defer { loading = false }
    let search = trimmedQuery
    let wanted = search == readQuery ? max(read, Self.pageSize) : Self.pageSize
    var fetched: [InboxItem] = []
    var cursor: InboxCursor?
    do {
      repeat {
        let list = try await page(app, search: search, cursor: cursor, limit: min(wanted - fetched.count, 100))
        fetched += list.items
        cursor = list.nextCursor
      } while cursor != nil && fetched.count < wanted
      guard ticket > appliedLoad else { return }
      appliedLoad = ticket
      items = Self.adding(fetched, to: [])
      read = fetched.count
      readQuery = search
      nextCursor = cursor
      error = nil
      moreFailed = false
      if search.isEmpty { await updateBadge(app) }
    } catch let error as JuniorAPIError {
      self.error = error
    } catch {}
  }

  /// Read which Threads are pinned, which only the Pinned filter needs. The
  /// first page of Threads holds every pin.
  func loadPins(_ app: AppModel) async {
    guard filter == .pinned else { return }
    do {
      let list = try await app.call(.listThreads, as: ThreadList.self)
      pinnedThreadIds = Set(list.threads.filter { $0.pinnedAt != nil }.map(\.threadId))
      pinsFailed = false
    } catch {
      if !Task.isCancelled { pinsFailed = true }
    }
  }

  /// Keep the badge equal to "To do". A list with more pages can miss
  /// waiting items, so then the server counts them.
  private func updateBadge(_ app: AppModel) async {
    if nextCursor == nil {
      app.showInboxCount(items.filter(\.needsViewer).count)
    } else {
      await app.refreshInboxCount()
    }
  }

  /// Read the page after the last one, when the reader reaches the end.
  func loadMore(_ app: AppModel) async {
    guard let cursor = nextCursor, !loadingMore else { return }
    let ticket = startedLoads
    loadingMore = true
    defer { loadingMore = false }
    do {
      let list = try await page(app, search: readQuery, cursor: cursor, limit: Self.pageSize)
      // A load that started since then replaces the list.
      guard ticket == startedLoads else { return }
      items = Self.adding(list.items, to: items)
      read += list.items.count
      nextCursor = list.nextCursor
      moreFailed = false
    } catch {
      // Scrolling away from the end cancels the read; that is no failure.
      if ticket == startedLoads, !Task.isCancelled { moreFailed = true }
    }
  }

  private static let pageSize = 50

  // `waiting` puts what waits on the viewer first, newest first, so the
  // first page holds what needs them. The default pages oldest first.
  private func page(_ app: AppModel, search: String, cursor: InboxCursor?, limit: Int) async throws -> InboxItemList {
    var arguments: [String: JSONValue] = ["limit": .number(Double(limit)), "sort": "waiting"]
    if !search.isEmpty { arguments["q"] = .string(search) }
    if let cursor { arguments["cursor"] = .string(cursor.rawValue) }
    return try await app.call(.searchInboxItems, arguments, as: InboxItemList.self)
  }

  /// The open items of a page that `kept` does not hold yet. A search also
  /// returns archived matches, and an item that starts or stops waiting on
  /// the viewer while they page can come twice.
  private static func adding(_ page: [InboxItem], to kept: [InboxItem]) -> [InboxItem] {
    var seen = Set(kept.map(\.id))
    return kept + page.filter { $0.status == .open && seen.insert($0.id).inserted }
  }

  /// How many items wait on you for each filter. Empty until they are all read.
  var counts: [InboxFilter: Int] {
    appliedLoad == 0 ? [:] : InboxFilter.counts(of: items, hasMore: nextCursor != nil)
  }

  /// "To do" (the items that the badge counts) and "FYI", newest first, of
  /// what the filter shows.
  public var groups: [(id: String, title: String, items: [InboxItem])] {
    let shown = items.filter { filter.includes($0, pinned: pinnedThreadIds ?? []) }
    let newest = shown.sorted { ($0.createdAt.date ?? .distantPast) > ($1.createdAt.date ?? .distantPast) }
    let toDo = newest.filter(\.needsViewer)
    let fyi = newest.filter { !$0.needsViewer }
    return [("to-do", "To do", toDo), ("fyi", "FYI", fyi)].filter { !$0.items.isEmpty }
  }

  /// The next item after this one, in Inbox order.
  func next(after id: InboxItemID) -> InboxItem? {
    let ordered = groups.flatMap(\.items)
    guard let index = ordered.firstIndex(where: { $0.id == id }) else { return ordered.first }
    return ordered.dropFirst(index + 1).first
  }
}
