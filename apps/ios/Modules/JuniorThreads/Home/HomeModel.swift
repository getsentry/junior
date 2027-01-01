import JuniorKit
import JuniorState
import Observation
import SwiftUI

/// The home list (`listThreads`): up to 50 Threads, newest
/// activity first, and the search query. With `spaceId`, the Threads of that
/// Space.
@MainActor
@Observable
final class HomeModel {
  var rows: [MCPThread] = []
  var loading = false
  var error: JuniorAPIError?
  var query = ""
  var collapsed: Set<String> {
    didSet { UserDefaults.standard.set(Array(collapsed), forKey: "collapsedSections") }
  }

  private let spaceId: SpaceID?

  init(spaceId: SpaceID?) {
    self.spaceId = spaceId
    collapsed = Set(UserDefaults.standard.stringArray(forKey: "collapsedSections") ?? [])
  }

  func sections(clock: DisplayClock) -> [ThreadSection] {
    let searching = !query.trimmingCharacters(in: .whitespaces).isEmpty
    let visible = searching ? rows : rows.filter { $0.archivedAt == nil }
    return threadSections(visible, clock: clock)
  }

  /// A load started for an older query or tick can finish last; apply only
  /// responses newer than the last applied one.
  private var startedLoads = 0
  private var appliedLoad = 0

  /// Load the list for the current query. A search also finds archived ones.
  func load(_ app: AppModel) async {
    startedLoads += 1
    let ticket = startedLoads
    loading = rows.isEmpty
    defer { loading = false }
    let trimmed = String(query.trimmingCharacters(in: .whitespaces).prefix(200))
    var arguments: [String: JSONValue] = [:]
    if !trimmed.isEmpty { arguments["q"] = .string(trimmed) }
    if let spaceId { arguments["spaceId"] = .string(spaceId.rawValue) }
    do {
      let list = try await app.call(.listThreads, arguments, as: ThreadList.self)
      guard ticket > appliedLoad else { return }
      appliedLoad = ticket
      rows = list.threads
      error = nil
      for row in rows { app.followLiveActivity(row, working: row.turnActive) }
    } catch let error as JuniorAPIError {
      self.error = error
    } catch {}
  }

  /// A refresh failed while rows show; the list keeps them.
  var refreshFailed: Bool { error != nil && !rows.isEmpty }

  /// Archive or restore one row, optimistically. On failure the row goes
  /// back to how it was, found again by id since a load may have replaced
  /// the list meanwhile.
  func setArchived(_ row: MCPThread, archived: Bool, app: AppModel) async throws {
    let before = rows.first { $0.threadId == row.threadId }?.archivedAt
    update(row.threadId) { $0.archivedAt = archived ? ArchivedAt(Timestamp(raw: Date.now.ISO8601Format())) : nil }
    do {
      // `lastSeenAt` is the exact text from the server; archive compares it to
      // the millisecond and fails when the Thread has newer activity.
      _ = try await app.call(
        .archiveThreads,
        ArchiveResult.arguments(threadId: row.threadId, archived: archived, lastSeenAt: row.lastSeenAt),
        as: ArchiveResult.self)
    } catch {
      update(row.threadId) { $0.archivedAt = before }
      throw error
    }
  }

  func setPinned(_ row: MCPThread, pinned: Bool, app: AppModel) async throws {
    struct Pinned: Decodable, Sendable { var pinnedAt: PinnedAt? }
    let result = try await app.call(
      .pinThread, ["threadId": .string(row.threadId.rawValue), "pinned": .bool(pinned)], as: Pinned.self)
    update(row.threadId) { $0.pinnedAt = result.pinnedAt }
  }

  func rename(_ row: MCPThread, title: String, app: AppModel) async throws {
    struct Renamed: Decodable, Sendable { var title: String }
    let result = try await app.call(
      .updateThread, ["threadId": .string(row.threadId.rawValue), "title": .string(title)], as: Renamed.self)
    update(row.threadId) { $0.title = result.title }
    app.didRename(SavedTitle(threadId: row.threadId, title: result.title))
  }

  private func update(_ id: ThreadID, _ change: (inout MCPThread) -> Void) {
    if let index = rows.firstIndex(where: { $0.threadId == id }) { change(&rows[index]) }
  }
}
