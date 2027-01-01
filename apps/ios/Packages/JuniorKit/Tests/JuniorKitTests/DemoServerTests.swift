import Foundation
import Testing
@testable import JuniorKit

/// The demo through `JuniorClient`, so every result decodes as the app reads it.
@Suite struct DemoServerTests {
  private func demo(_ clock: ManualClock = ManualClock()) -> JuniorClient {
    let credentials = OAuthCredentials(
      server: .demo, clientID: "demo", tokenEndpoint: JuniorServer.demo.page("/api/oauth/token")!,
      accessToken: "demo", refreshToken: nil, expiresAt: .distantFuture, scope: nil)
    let server = DemoServer(now: { clock.now })
    return JuniorClient(server: .demo, store: MemoryStore(credentials), transport: server.transport)
  }

  private func id(_ value: ThreadID) -> [String: JSONValue] { ["threadId": .string(value.rawValue)] }

  private func archiveArguments(_ threadId: ThreadID, lastSeenAt: String) -> [String: JSONValue] {
    ["threads": .array([.object(["threadId": .string(threadId.rawValue), "lastSeenAt": .string(lastSeenAt)])])]
  }

  @Test func answersEveryScreen() async throws {
    let clock = ManualClock()
    let client = demo(clock)
    _ = try await client.serverInfo()
    let user = try await client.call(.getCurrentUser, as: CurrentUser.self)
    #expect(user.email == "demo@example.com")
    let active = try await client.call(.listThreads, as: ThreadList.self)
    let archived = try await client.call(.listThreads, ["status": "archived"], as: ThreadList.self)
    #expect(!archived.threads.isEmpty && archived.threads.allSatisfy { $0.archivedAt != nil })
    // The mock data's times move to the demo's start.
    let lastSeen = try #require(active.threads.first?.lastSeenAt.date)
    #expect(abs(lastSeen.timeIntervalSince(clock.now)) < 3600)
    #expect(active.threads.contains { $0.treeState == .needsInput })
    // A search reads summaries as well as titles.
    let found = try await client.call(.listThreads, ["q": "serializer"], as: ThreadList.self)
    #expect(!found.threads.isEmpty)
    #expect(found.threads.allSatisfy { $0.summary?.contains("serializer") == true })
    for row in active.threads + archived.threads {
      let state = try await client.call(.getThread, id(row.threadId), as: ThreadState.self)
      #expect(state.thread.threadId == row.threadId)
      _ = try await client.call(
        .listThreadMessages, id(row.threadId).merging(["limit": 30]) { a, _ in a }, as: MessagePage.self)
    }
    let items = try await client.call(.searchInboxItems, ["limit": 50], as: InboxItemList.self)
    #expect(!items.items.isEmpty)
    let replyNotice = try #require(items.items.first { $0.id == "qa-reply-dashboard-qa" })
    #expect(replyNotice.canAct && !replyNotice.needsViewer)
    let todo = try #require(items.items.first { $0.id == "qa-todo-preview-deploy" })
    #expect(todo.question == nil && todo.needsViewer)
    #expect(Set(items.items.map(InboxFilter.askType)) == [.prs, .decisions, .todos, .other])
    for item in items.items {
      _ = try await client.call(.getInboxItem, ["id": .string(item.id.rawValue)], as: InboxItem.self)
      for threadId in item.threadIds {
        _ = try await client.call(.getThread, id(threadId), as: ThreadState.self)
      }
    }
    let automations = try await client.call(.searchAutomations, as: AutomationList.self)
    #expect(!automations.automations.isEmpty)
    for automation in automations.automations {
      _ = try await client.call(.getAutomation, ["id": .string(automation.id.rawValue)], as: Automation.self)
      let runs = try await client.call(
        .listAutomationExecutions, ["id": .string(automation.id.rawValue)], as: AutomationRunList.self)
      for threadId in runs.executions.compactMap(\.threadId) {
        _ = try await client.call(.getThread, id(threadId), as: ThreadState.self)
      }
    }
  }

  @Test func repliesToASentMessage() async throws {
    let clock = ManualClock()
    let client = demo(clock)
    let list = try await client.call(.listThreads, as: ThreadList.self)
    let row = try #require(list.threads.first { !$0.turnActive })
    let sent = try await client.call(
      .sendThreadMessage, id(row.threadId).merging(["message": "Hello", "idempotencyKey": "k1"]) { a, _ in a },
      as: AcceptedMessage.self)
    let working = try await client.call(
      .getThread, id(row.threadId).merging(["after": .string(sent.cursor.rawValue)]) { a, _ in a },
      as: ThreadState.self)
    #expect(working.thread.turnActive && working.thread.treeState == .working)
    #expect(working.messages?.map(\.text) == ["Hello"])

    let retry = try await client.call(
      .sendThreadMessage, id(row.threadId).merging(["message": "Hello", "idempotencyKey": "k1"]) { a, _ in a },
      as: AcceptedMessage.self)
    #expect(retry.status == .duplicate)

    clock.advance(DemoServer.replyDelay)
    let done = try await client.call(
      .getThread, id(row.threadId).merging(["after": .string(working.cursor.rawValue)]) { a, _ in a },
      as: ThreadState.self)
    #expect(!done.thread.turnActive && done.thread.treeState == .done)
    #expect(done.messages?.map(\.isAssistant) == [true])
  }

  @Test func createsAThread() async throws {
    let client = demo()
    let accepted = try await client.call(
      .createThread, ["message": "Check the deploy", "visibility": "private"], as: AcceptedMessage.self)
    let list = try await client.call(.listThreads, as: ThreadList.self)
    #expect(list.threads.first?.threadId == accepted.threadId)
    #expect(list.threads.first?.title == "Check the deploy")
    #expect(list.threads.first?.treeState == .working)
    struct Stopped: Decodable, Sendable { var status: String }
    _ = try await client.call(.stopThread, id(accepted.threadId), as: Stopped.self)
    let stopped = try await client.call(.listThreads, as: ThreadList.self)
    #expect(stopped.threads.first?.treeState == .done)
  }

  @Test func archivesAndPins() async throws {
    let client = demo()
    let list = try await client.call(.listThreads, as: ThreadList.self)
    let row = try #require(list.threads.first { !$0.turnActive })
    await #expect(throws: JuniorAPIError.tool("Thread received new activity.")) {
      try await client.call(
        .archiveThreads, archiveArguments(row.threadId, lastSeenAt: "2020-01-01T00:00:00Z"),
        as: ThreadList.self)
    }
    struct Archived: Decodable, Sendable {
      struct Row: Decodable, Sendable { var threadId: ThreadID }
      var threads: [Row]
    }
    let result = try await client.call(
      .archiveThreads, archiveArguments(row.threadId, lastSeenAt: row.lastSeenAt.raw), as: Archived.self)
    #expect(result.threads.map(\.threadId) == [row.threadId])
    let archived = try await client.call(.listThreads, ["status": "archived"], as: ThreadList.self)
    #expect(archived.threads.contains { $0.threadId == row.threadId })

    struct Pinned: Decodable, Sendable { var pinnedAt: PinnedAt? }
    let pinned = try await client.call(.pinThread, id(row.threadId), as: Pinned.self)
    #expect(pinned.pinnedAt != nil)
    let restored = try await client.call(.listThreads, as: ThreadList.self)
    #expect(restored.threads.contains { $0.threadId == row.threadId && $0.pinnedAt != nil })
  }

  @Test func renames() async throws {
    let client = demo()
    let list = try await client.call(.listThreads, as: ThreadList.self)
    let row = try #require(list.threads.first)
    struct Renamed: Decodable, Sendable { var title: String }
    let renamed = try await client.call(
      .updateThread, id(row.threadId).merging(["title": "  Checkout fix  "]) { a, _ in a },
      as: Renamed.self)
    #expect(renamed.title == "Checkout fix")
    let state = try await client.call(.getThread, id(row.threadId), as: ThreadState.self)
    #expect(state.thread.title == "Checkout fix")
    await #expect(throws: JuniorAPIError.tool("The title must have 1 to 200 characters.")) {
      try await client.call(
        .updateThread, id(row.threadId).merging(["title": " "]) { a, _ in a }, as: Renamed.self)
    }
  }

  @Test func detachesFromSlack() async throws {
    let client = demo()
    let list = try await client.call(.listThreads, as: ThreadList.self)
    let row = try #require(list.threads.first { $0.deliveryPaused == false })
    struct Delivery: Decodable, Sendable { var deliveryPaused: Bool }
    for paused in [true, false] {
      let changed = try await client.call(
        .updateThread, id(row.threadId).merging(["deliveryPaused": .bool(paused)]) { a, _ in a },
        as: Delivery.self)
      #expect(changed.deliveryPaused == paused)
      let state = try await client.call(.getThread, id(row.threadId), as: ThreadState.self)
      #expect(state.thread.deliveryPaused == paused)
    }
  }

  @Test func listsAndStartsThreadsInASpace() async throws {
    let client = demo()
    let list = try await client.call(.listSpaces, as: SpaceList.self)
    let space = try #require(list.spaces.first { $0.visibility == .public })
    let root = try await client.call(.getThread, id(space.rootThreadId), as: ThreadState.self)
    #expect(root.thread.title == space.name)
    let inSpace: [String: JSONValue] = ["spaceId": .string(space.id.rawValue)]
    let before = try await client.call(.listThreads, inSpace, as: ThreadList.self).threads
    #expect(!before.isEmpty && !before.contains { $0.threadId == space.rootThreadId })
    let started = try await client.startThread(
      "Plan the cutover", visibility: space.visibility, spaceId: space.id, idempotencyKey: UUID())
    let after = try await client.call(.listThreads, inSpace, as: ThreadList.self).threads
    #expect(after.map(\.threadId) == [started.threadId] + before.map(\.threadId))
    // Home lists no Thread that is in a Space.
    let home = try await client.call(.listThreads, as: ThreadList.self).threads
    #expect(Set(home.map(\.threadId)).isDisjoint(with: after.map(\.threadId)))
  }

  @Test func createsASpace() async throws {
    let client = demo()
    var draft = NewSpace()
    draft.name = "  "
    #expect(!draft.isComplete)
    draft.name = String(repeating: "a", count: 79) + "👍🏼"
    draft.limitLengths()
    #expect(draft.name == String(repeating: "a", count: 79))
    draft.name = " Data exports "
    draft.visibility = .private
    let space = try await client.call(.createSpace, draft.arguments, as: Space.self)
    #expect(space.name == "Data exports" && space.visibility == .private)
    let list = try await client.call(.listSpaces, as: SpaceList.self)
    #expect(list.spaces.contains(space))
    let root = try await client.call(.getThread, id(space.rootThreadId), as: ThreadState.self)
    #expect(root.thread.title == space.name)
  }

  @Test func savesNotificationHours() async throws {
    let client = demo()
    var schedule = try await client.call(.getNotificationSettings, as: NotificationSettings.self).schedule
    #expect(schedule.pushesReplies)
    schedule.pushesReplies = false
    schedule.start = "08:00"
    schedule.timezone = "Europe/Vienna"
    _ = try await client.call(.saveNotificationSchedule, schedule.arguments, as: NotificationSettings.self)
    let saved = try await client.call(.getNotificationSettings, as: NotificationSettings.self)
    #expect(saved.schedule == schedule)
    #expect(saved.timezone == "Europe/Vienna" && saved.automaticTimezone == nil)
  }
}
