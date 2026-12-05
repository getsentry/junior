import JuniorKit
import JuniorState
import SwiftUI

/// Shared Inbox data (`searchInboxItems`): open Inbox items, 50 at most.
@MainActor
@Observable
public final class InboxModel {
  var items: [InboxItem] = []
  /// More items match than the list holds.
  var truncated = false
  var loading = false
  var error: JuniorAPIError?
  var query = ""

  private var startedLoads = 0
  private var appliedLoad = 0

  var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

  public init() {}

  /// Load the list; out-of-order responses (an older search) are dropped.
  func load(_ app: AppModel) async {
    startedLoads += 1
    let ticket = startedLoads
    loading = items.isEmpty
    defer { loading = false }
    // `waiting` puts what waits on the viewer first, newest first, so the
    // one page holds what needs them. The default pages oldest first.
    var arguments: [String: JSONValue] = ["limit": 50, "sort": "waiting"]
    let trimmed = String(query.trimmingCharacters(in: .whitespaces).prefix(200))
    if !trimmed.isEmpty { arguments["q"] = .string(trimmed) }
    do {
      let list = try await app.call("searchInboxItems", arguments, as: InboxItemList.self)
      guard ticket > appliedLoad else { return }
      appliedLoad = ticket
      // A search also returns archived matches; the app lists open items.
      items = list.items.filter { $0.status == "open" }
      truncated = list.nextCursor != nil
      error = nil
    } catch let error as JuniorAPIError {
      self.error = error
    } catch {}
  }

  /// "Needs you" (the items that the badge counts) and "FYI", newest first.
  public var groups: [(id: String, title: String, items: [InboxItem])] {
    let newest = items.sorted { ($0.createdAt.date ?? .distantPast) > ($1.createdAt.date ?? .distantPast) }
    let needsYou = newest.filter(\.needsViewer)
    let fyi = newest.filter { !$0.needsViewer }
    return [("needs-you", "Needs you", needsYou), ("fyi", "FYI", fyi)].filter { !$0.items.isEmpty }
  }

  /// The next item after this one, in Inbox order.
  func next(after id: String) -> InboxItem? {
    let ordered = groups.flatMap(\.items)
    guard let index = ordered.firstIndex(where: { $0.id == id }) else { return ordered.first }
    return ordered.dropFirst(index + 1).first
  }
}
