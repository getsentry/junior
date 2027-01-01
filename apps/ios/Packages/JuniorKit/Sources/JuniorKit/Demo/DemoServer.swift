import Foundation

/// Junior's REST API in process, over mock data, for people who have no
/// Junior to sign in to, such as App Review. The routes follow the real ones
/// closely enough that every screen works; a new message gets a canned
/// reply. `scripts/export-demo-data.mjs` writes the data from the mock
/// server, so the demo and the UI tests show the same Threads.
public actor DemoServer {
  private var threads: [DemoThread]
  private var inboxItems: [JSONObject]
  /// `{ automation, runs }` for each Automation.
  private var automations: [JSONObject]
  private var spaces: [JSONObject]
  /// Live Activity choices: Threads and Automations by id, and pinned Threads.
  private var liveActivities: Set<String> = []
  private var liveActivityPinnedThreads = false
  private var liveActivityStaleMinutes = 60
  private var notificationSchedule: JSONObject = [
    "followSlack": false, "workingHoursOnly": true, "days": .array([1, 2, 3, 4, 5]), "start": "09:00", "end": "18:00",
  ]
  /// Idempotency keys of sent messages, so a retry sends nothing.
  private var sent: [String: (threadId: String, messageId: String)] = [:]
  private let now: @Sendable () -> Date

  /// How long Junior "works" before the canned reply.
  static let replyDelay: TimeInterval = 2
  static let reply =
    "This is the demo, so I can't act on that here. In your workspace, I work on the request with your tools and reply in this thread."

  public init(now: @escaping @Sendable () -> Date = { Date() }) {
    let data = DemoData.load(movedTo: now())
    threads = data.threads
    inboxItems = data.inboxItems
    automations = data.automations
    spaces = data.spaces
    self.now = now
  }

  /// A transport for `JuniorClient` that answers from this server.
  public nonisolated var transport: HTTPTransport {
    { request in try await self.respond(to: request) }
  }

  /// Answer one request to a REST route. A refusal gets status 400 and its
  /// message, as Junior sends it.
  func respond(to request: URLRequest) throws -> (Data, URLResponse) {
    deliverReplies()
    let url = request.url ?? JuniorServer.demo.apiURL
    var status = 200
    let body: JSONValue
    do {
      body = try answer(request, url: url)
    } catch let error as DemoToolError {
      status = 400
      body = .object(["error": .string(error.message)])
    }
    let data = try JSONEncoder().encode(body)
    let response = HTTPURLResponse(
      url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
    return (data, response)
  }

  /// The route of a request, with its path, query, and body arguments.
  private func answer(_ request: URLRequest, url: URL) throws -> JSONValue {
    let method = request.httpMethod ?? "GET"
    let path = url.path()
    var arguments: JSONObject = [:]
    if method == "GET" {
      for item in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] {
        if let value = item.value { arguments[item.name] = .string(value) }
      }
    } else if let body = request.httpBody, !body.isEmpty {
      arguments = try JSONDecoder().decode(JSONValue.self, from: body).object ?? [:]
    }
    // A route with fewer path arguments wins, so `/count` is not an id.
    for route in RESTRoute.allCases.sorted(by: { $0.parameterCount < $1.parameterCount }) {
      guard let parameters = route.match(method: method, path: path) else { continue }
      return try call(route, arguments.merging(parameters) { _, fromPath in fromPath })
    }
    throw DemoToolError("\(method) \(path) not found.")
  }

  private func call(_ route: RESTRoute, _ arguments: JSONObject) throws -> JSONValue {
    switch route {
    case .getCurrentUser: return .object(["email": "demo@example.com"])
    case .listThreads: return searchThreads(arguments)
    case .getThread: return try getThread(arguments)
    case .listThreadMessages: return try listMessages(arguments)
    case .createThread: return try createThread(arguments)
    case .sendThreadMessage: return try sendMessage(arguments)
    case .createAttachmentUpload: throw DemoToolError("The demo cannot send images.")
    case .archiveThreads: return try archive(arguments)
    case .pinThread: return try pin(arguments)
    case .updateThread: return try update(arguments)
    case .leaveThread: return try leave(arguments)
    case .startLiveActivity:
      let index = try threadIndex(arguments)
      return .object(["threadId": .string(threads[index].id)])
    case .saveApnsToken, .deleteApnsToken: return .object([:])
    case .getNotificationSettings, .deletePushDevice: return notificationSettings()
    case .saveNotificationSchedule:
      notificationSchedule = arguments
      return notificationSettings()
    case .sendTestNotification: throw DemoToolError("The demo sends no notifications.")
    case .getThreadLiveActivity, .setThreadLiveActivity:
      let id = try threads[threadIndex(arguments)].id
      if route == .setThreadLiveActivity { setLiveActivity(id, arguments.flag("enabled")) }
      return .object(["enabled": .bool(liveActivities.contains(id)), "pinned": false])
    case .getAutomationLiveActivity, .setAutomationLiveActivity:
      let id = arguments.text("id") ?? ""
      if route == .setAutomationLiveActivity { setLiveActivity(id, arguments.flag("enabled")) }
      return .object(["enabled": .bool(liveActivities.contains(id))])
    case .getLiveActivitySettings, .saveLiveActivitySettings:
      if route == .saveLiveActivitySettings {
        if let pinned = arguments.flag("pinnedThreads") { liveActivityPinnedThreads = pinned }
        if let minutes = arguments.integer("staleMinutes") { liveActivityStaleMinutes = minutes }
      }
      return .object([
        "pinnedThreads": .bool(liveActivityPinnedThreads),
        "staleMinutes": .number(Double(liveActivityStaleMinutes)),
      ])
    case .markThreadRead:
      let index = try threadIndex(arguments)
      let lastReadSeq = arguments.integer("lastReadSeq") ?? threads[index].lastSeq
      return .object(["lastReadSeq": .number(Double(lastReadSeq))])
    case .stopThread: return try stop(arguments)
    case .cancelQueuedMessages:
      let index = try threadIndex(arguments)
      let ids = threads[index].pending.compactMap { $0["messageId"] }
      threads[index].pending = []
      return .object([
        "cancelledCount": .number(Double(ids.count)), "cancelledInboundMessageIds": .array(ids),
        "threadId": .string(threads[index].id),
      ])
    case .searchInboxItems: return searchInboxItems(arguments)
    case .countInboxItems:
      let waiting = inboxItems.filter { $0["status"]?.string == "open" && $0["needsViewer"]?.bool == true }
      return .object(["needsViewer": .number(Double(waiting.count))])
    case .getInboxItem:
      guard let item = inboxItems.first(where: { $0["id"]?.string == arguments.text("id") }) else {
        throw DemoToolError("Inbox item not found.")
      }
      return .object(item)
    case .actOnInboxItem: throw DemoToolError("The demo cannot answer questions.")
    case .searchAutomations: return searchAutomations(arguments)
    case .getAutomation: return try automation(arguments)["automation"] ?? .null
    case .listAutomationExecutions: return try automationRuns(arguments)
    case .listSpaces: return .object(["spaces": .array(spaces.map { JSONValue.object($0) })])
    case .createSpace: return try createSpace(arguments)
    }
  }

  private func notificationSettings() -> JSONValue {
    let timezone = notificationSchedule.text("timezone")
    return .object([
      "schedule": .object(notificationSchedule), "timezone": .string(timezone ?? TimeZone.current.identifier),
      "timezoneSource": timezone == nil ? "default" : "manual", "devices": .array([]),
    ])
  }

  private func setLiveActivity(_ id: String, _ enabled: Bool?) {
    if enabled == true { liveActivities.insert(id) } else { liveActivities.remove(id) }
  }

  // MARK: Threads

  private func searchThreads(_ arguments: JSONObject) -> JSONValue {
    let spaceId = arguments.text("spaceId")
    var rows = threads.filter { $0.listed && $0.spaceId == spaceId }
    if let query = arguments.text("q")?.lowercased() {
      // A search finds archived Threads too.
      rows = rows.filter { $0.searchText.contains(query) }
    } else {
      let archived = arguments.text("status") == "archived"
      rows = rows.filter { $0.summary.has("archivedAt") == archived }
    }
    rows.sort { $0.lastSeenAt > $1.lastSeenAt }
    return .object(["threads": .array(rows.prefix(50).map { JSONValue.object($0.summary) })])
  }

  private func getThread(_ arguments: JSONObject) throws -> JSONValue {
    let thread = try threads[threadIndex(arguments)]
    var result = thread.state
    if let after = arguments.text("after") {
      guard let afterSeq = cursorSeq(after) else {
        throw DemoToolError("The cursor is not valid. Omit `after` to read the current state.")
      }
      let newer = thread.messages.filter { messageSeq($0) > afterSeq }
      let page = Array(newer.prefix(20))
      result["messages"] = .array(page.map { JSONValue.object($0) })
      if newer.count > page.count { result["hasMore"] = true }
      result["cursor"] = cursor(page.last.map(messageSeq) ?? afterSeq)
    } else {
      if let reply = thread.messages.last(where: { $0["role"]?.string == "assistant" }) {
        result["lastReply"] = .object(reply)
      }
      result["cursor"] = cursor(thread.lastSeq)
    }
    return .object(result)
  }

  private func listMessages(_ arguments: JSONObject) throws -> JSONValue {
    let thread = try threads[threadIndex(arguments)]
    var older = thread.messages
    if let before = arguments.text("before") {
      guard let beforeSeq = cursorSeq(before) else {
        throw DemoToolError("The cursor is not valid. Omit `before` to read the newest messages.")
      }
      older = older.filter { messageSeq($0) < beforeSeq }
    }
    let page = Array(older.suffix(min(max(arguments.integer("limit") ?? 10, 1), 50)))
    var result: JSONObject = ["messages": .array(page.map { JSONValue.object($0) })]
    if older.count > page.count, let first = page.first { result["nextCursor"] = cursor(messageSeq(first)) }
    return .object(result)
  }

  private func createThread(_ arguments: JSONObject) throws -> JSONValue {
    let message = try messageText(arguments)
    if let duplicate = try duplicate(arguments) { return duplicate }
    let id = "demo:\(UUID().uuidString.lowercased())"
    let stamp = timestamp(now())
    var thread = DemoThread(
      summary: [
        "threadId": .string(id), "title": .string(arguments.text("title") ?? title(for: message)),
        "status": "working", "turnActive": true, "treeState": "working", "surface": "api",
        "startedAt": stamp, "lastSeenAt": stamp,
        "url": .string(JuniorServer.demo.page("/conversations/\(id)")!.absoluteString),
      ], messages: [], pending: [], authorization: nil, listed: true,
      spaceId: arguments.text("spaceId"))
    let messageId = append(message, to: &thread)
    threads.insert(thread, at: 0)
    remember(arguments, id, messageId)
    return accepted(thread, messageId: messageId, status: "accepted", cursor: -1)
  }

  /// A new Space has an empty root Thread with its name.
  private func createSpace(_ arguments: JSONObject) throws -> JSONValue {
    guard let name = arguments.text("name"), name.utf16.count <= NewSpace.nameMaxLength else {
      throw DemoToolError("The name must have 1 to \(NewSpace.nameMaxLength) characters.")
    }
    let rootId = "demo:\(UUID().uuidString.lowercased())"
    let stamp = timestamp(now())
    threads.insert(
      DemoThread(
        summary: [
          "threadId": .string(rootId), "title": .string(name), "status": "done", "turnActive": false,
          "treeState": "done", "surface": "api", "startedAt": stamp, "lastSeenAt": stamp,
          "url": .string(JuniorServer.demo.page("/conversations/\(rootId)")!.absoluteString),
        ], messages: [], pending: [], authorization: nil, listed: false),
      at: 0)
    let space: JSONObject = [
      "id": .string(UUID().uuidString.lowercased()), "name": .string(name),
      "visibility": arguments["visibility"] ?? "public",
      "rootThreadId": .string(rootId),
    ]
    spaces.append(space)
    spaces.sort { ($0.text("name") ?? "") < ($1.text("name") ?? "") }
    return .object(space)
  }

  private func sendMessage(_ arguments: JSONObject) throws -> JSONValue {
    let index = try threadIndex(arguments)
    let message = try messageText(arguments)
    if let duplicate = try duplicate(arguments) { return duplicate }
    let lastSeq = threads[index].lastSeq
    let messageId = append(message, to: &threads[index])
    remember(arguments, threads[index].id, messageId)
    return accepted(threads[index], messageId: messageId, status: "accepted", cursor: lastSeq)
  }

  /// A person's message: Junior starts working, and a new message restores
  /// an archived Thread.
  private func append(_ text: String, to thread: inout DemoThread) -> String {
    let messageId = UUID().uuidString.lowercased()
    let stamp = timestamp(now())
    thread.messages.append([
      "seq": .number(Double(thread.lastSeq + 1)), "messageId": .string(messageId), "createdAt": stamp,
      "role": "user", "author": "You", "text": .string(text),
    ])
    thread.summary["status"] = "working"
    thread.summary["turnActive"] = true
    thread.summary["treeState"] = "working"
    thread.summary["lastSeenAt"] = stamp
    thread.summary["archivedAt"] = nil
    thread.replyAt = now().addingTimeInterval(Self.replyDelay)
    return messageId
  }

  /// The canned replies that are due, as a finished Turn.
  private func deliverReplies() {
    let date = now()
    for index in threads.indices {
      guard let replyAt = threads[index].replyAt, replyAt <= date else { continue }
      let stamp = timestamp(date)
      threads[index].messages.append([
        "seq": .number(Double(threads[index].lastSeq + 1)), "messageId": .string(UUID().uuidString.lowercased()),
        "createdAt": stamp, "role": "assistant", "author": "Junior", "text": .string(Self.reply),
      ])
      threads[index].summary["status"] = "done"
      threads[index].summary["turnActive"] = false
      threads[index].summary["treeState"] = "done"
      threads[index].summary["lastSeenAt"] = stamp
      threads[index].replyAt = nil
    }
  }

  private func accepted(_ thread: DemoThread, messageId: String, status: String, cursor seq: Int)
    -> JSONValue
  {
    var result: JSONObject = [
      "threadId": .string(thread.id), "messageId": .string(messageId), "status": .string(status),
      "pendingMessages": .array(thread.pending), "cursor": cursor(seq),
    ]
    result["url"] = thread.summary["url"]
    result["authorization"] = thread.authorization
    return .object(result)
  }

  private func duplicate(_ arguments: JSONObject) throws -> JSONValue? {
    guard let key = arguments.text("idempotencyKey"), let sent = sent[key],
      let thread = threads.first(where: { $0.id == sent.threadId })
    else { return nil }
    // The cursor starts before the message, so a follow still reads its reply.
    let seq = thread.messages.first { $0["messageId"]?.string == sent.messageId }.map(messageSeq) ?? 0
    return accepted(thread, messageId: sent.messageId, status: "duplicate", cursor: seq - 1)
  }

  private func remember(_ arguments: JSONObject, _ threadId: String, _ messageId: String) {
    if let key = arguments.text("idempotencyKey") { sent[key] = (threadId, messageId) }
  }

  /// Archive or restore the listed Threads, or archive the done ones.
  private func archive(_ arguments: JSONObject) throws -> JSONValue {
    let archived = arguments.flag("archived") ?? true
    let changed: [Int]
    if arguments.text("filter") == "done" {
      guard archived else { throw DemoToolError("A restore takes `threads`, not `filter`.") }
      changed = archiveDone()
    } else if let rows = arguments["threads"]?.array?.compactMap(\.object), !rows.isEmpty {
      changed = try rows.map { try archive($0, archived: archived) }
    } else {
      throw DemoToolError("Pass `threads` or `filter`.")
    }
    return .object([
      "threads": .array(
        changed.map { index in
          .object([
            "threadId": .string(threads[index].id),
            "archivedAt": threads[index].summary["archivedAt"] ?? .null,
          ])
        })
    ])
  }

  private func archive(_ row: JSONObject, archived: Bool) throws -> Int {
    let index = try threadIndex(row)
    // Like the real tool, archive takes the newest activity time.
    if archived, row.text("lastSeenAt").flatMap(Date.junior) != threads[index].lastSeenAt {
      throw DemoToolError("Thread received new activity.")
    }
    threads[index].summary["archivedAt"] = archived ? timestamp(now()) : nil
    return index
  }

  /// Done Threads that nobody pinned and that wait on nobody.
  private func archiveDone() -> [Int] {
    var changed: [Int] = []
    for index in threads.indices {
      let summary = threads[index].summary
      guard threads[index].listed, summary["status"]?.string == "done", summary["turnActive"]?.bool != true,
        !summary.has("pinnedAt"), !summary.has("archivedAt")
      else { continue }
      threads[index].summary["archivedAt"] = timestamp(now())
      changed.append(index)
    }
    return changed
  }

  private func pin(_ arguments: JSONObject) throws -> JSONValue {
    let index = try threadIndex(arguments)
    let pinned = arguments.flag("pinned") ?? true
    threads[index].summary["pinnedAt"] = pinned ? timestamp(now()) : nil
    // A pin restores an archived Thread.
    if pinned { threads[index].summary["archivedAt"] = nil }
    return .object(["pinnedAt": threads[index].summary["pinnedAt"] ?? .null])
  }

  /// The demo changes the title or the Slack replies, the fields that the app sets.
  private func update(_ arguments: JSONObject) throws -> JSONValue {
    let index = try threadIndex(arguments)
    if let paused = arguments.flag("deliveryPaused") {
      guard threads[index].summary.has("deliveryPaused") else {
        throw DemoToolError("Only a conversation with a Slack thread can detach.")
      }
      threads[index].summary["deliveryPaused"] = .bool(paused)
      return .object(["deliveryPaused": .bool(paused)])
    }
    guard let title = arguments.text("title"), title.utf16.count <= threadTitleMaxLength else {
      throw DemoToolError("The title must have 1 to \(threadTitleMaxLength) characters.")
    }
    threads[index].summary["title"] = .string(title)
    return .object(["title": .string(title)])
  }

  /// Leave removes the Thread from the viewer's feed.
  private func leave(_ arguments: JSONObject) throws -> JSONValue {
    let index = try threadIndex(arguments)
    threads[index].listed = false
    threads[index].summary["pinnedAt"] = nil
    return .object(["archivedAt": threads[index].summary["archivedAt"] ?? .null])
  }

  private func stop(_ arguments: JSONObject) throws -> JSONValue {
    let index = try threadIndex(arguments)
    let id = JSONValue.string(threads[index].id)
    guard threads[index].summary["turnActive"]?.bool == true else {
      return .object([
        "threadId": id, "status": "no_work", "stoppedInboundMessageIds": .array([]),
        "stoppedMessages": .array([]),
      ])
    }
    let dropped = threads[index].pending.compactMap { $0["messageId"] }
    threads[index].pending = []
    threads[index].replyAt = nil
    threads[index].summary["turnActive"] = false
    threads[index].summary["status"] = "done"
    threads[index].summary["treeState"] = "done"
    return .object([
      "threadId": id, "status": "requested", "stoppedInboundMessageIds": .array(dropped),
      "stoppedMessages": .array([]),
    ])
  }

  private func threadIndex(_ arguments: JSONObject) throws -> Int {
    guard let index = threads.firstIndex(where: { $0.id == arguments.text("threadId") }) else {
      throw DemoToolError("Thread not found.")
    }
    return index
  }

  private func messageText(_ arguments: JSONObject) throws -> String {
    guard let message = arguments.text("message") else { throw DemoToolError("The message is empty.") }
    return String(message.prefix(32_000))
  }

  /// Junior titles a new Thread from its first message.
  private func title(for message: String) -> String {
    let line = message.split(whereSeparator: \.isNewline).first.map(String.init) ?? message
    return line.count > 60 ? "\(line.prefix(59))…" : line
  }

  // MARK: Inbox items and Automations

  private func searchInboxItems(_ arguments: JSONObject) -> JSONValue {
    let words = arguments.text("q")?.lowercased()
    let threadId = arguments.text("threadId")
    let limit = min(max(arguments.integer("limit") ?? 50, 1), 100)
    let items = inboxItems.filter { item in
      guard item["status"]?.string == "open" else { return false }
      if let words {
        let text = "\(item["title"]?.string ?? "")\n\(item["body"]?.string ?? "")"
        guard text.lowercased().contains(words) else { return false }
      }
      if let threadId {
        guard item["threadIds"]?.array?.contains(.string(threadId)) == true else { return false }
      }
      return true
    }
    .sorted { parsedDate($0["updatedAt"]) > parsedDate($1["updatedAt"]) }
    // The cursor is the offset of the next page.
    let offset = min(max(Int(arguments.text("cursor") ?? "") ?? 0, 0), items.count)
    let end = min(offset + limit, items.count)
    var result: JSONObject = ["items": .array(items[offset..<end].map { JSONValue.object($0) })]
    if end < items.count { result["nextCursor"] = .string(String(end)) }
    return .object(result)
  }

  private func automation(_ arguments: JSONObject) throws -> JSONObject {
    guard let entry = automations.first(where: { $0["automation"]?["id"]?.string == arguments.text("id") }) else {
      throw DemoToolError("Automation not found.")
    }
    return entry
  }

  /// The runs of one Automation, newest first.
  private func automationRuns(_ arguments: JSONObject) throws -> JSONValue {
    .object(["executions": try automation(arguments)["runs"] ?? .array([])])
  }

  /// `attention`: blocked, unable to run, or a problem in the last run.
  private func searchAutomations(_ arguments: JSONObject) -> JSONValue {
    let query = arguments.text("q")?.lowercased()
    let scope = arguments.text("scope") ?? "all"
    let state = arguments.text("state") ?? "all"
    let skill = arguments.text("skill")
    let matches = automations.compactMap { $0["automation"]?.object }.filter { automation in
      let status = automation["status"]?.string ?? ""
      let task = automation["task"]?.object ?? [:]
      if let query {
        let fields = [automation["title"], task["instruction"], task["skill"], task["context"]]
        let text = fields.compactMap { $0?.string }.joined(separator: "\n").lowercased()
        guard text.contains(query) else { return false }
      }
      if scope == "mine", automation["ownedByYou"]?.bool != true { return false }
      if scope == "attention" {
        let problem = ["blocked", "failed"].contains(automation["lastRunStatus"]?.string ?? "")
        guard status == "blocked" || status == "unavailable" || problem else { return false }
      }
      if state != "all", status != state { return false }
      if let skill, task["skill"]?.string != skill { return false }
      return true
    }
    let pageSize = 20
    let page = max(arguments.integer("page") ?? 1, 1)
    let rows = matches.dropFirst((page - 1) * pageSize).prefix(pageSize)
    return .object([
      "automations": .array(rows.map { JSONValue.object($0) }), "total": .number(Double(matches.count)),
    ])
  }

  // MARK: Helpers

  private func cursor(_ seq: Int) -> JSONValue { .string("demo.\(seq)") }

  private func cursorSeq(_ cursor: String) -> Int? {
    cursor.hasPrefix("demo.") ? Int(cursor.dropFirst(5)) : nil
  }

  private func timestamp(_ date: Date) -> JSONValue { .string(demoTimestamp(date)) }
}

typealias JSONObject = [String: JSONValue]

func messageSeq(_ message: JSONObject) -> Int { Int(message["seq"]?.number ?? -1) }

func parsedDate(_ value: JSONValue?) -> Date { value?.string.flatMap(Date.junior) ?? .distantPast }

/// ISO 8601 with milliseconds, as Junior writes times.
func demoTimestamp(_ date: Date) -> String {
  date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}

extension JSONValue {
  var object: [String: JSONValue]? {
    if case .object(let value) = self { return value }
    return nil
  }

  var bool: Bool? {
    if case .bool(let value) = self { return value }
    return nil
  }

  var number: Double? {
    if case .number(let value) = self { return value }
    return nil
  }
}

extension [String: JSONValue] {
  /// A trimmed string argument, or nil when it is missing or empty.
  func text(_ key: String) -> String? {
    let value = self[key]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
    return value?.isEmpty == false ? value : nil
  }

  /// A boolean argument. A query sends it as `true` or `false`.
  func flag(_ key: String) -> Bool? {
    switch self[key] {
    case .bool(let value)?: return value
    case .string("true")?: return true
    case .string("false")?: return false
    default: return nil
    }
  }

  /// An integer argument. A query sends it as text.
  func integer(_ key: String) -> Int? {
    switch self[key] {
    case .number(let value)?: return Int(value)
    case .string(let value)?: return Int(value)
    default: return nil
    }
  }

  /// A key with a value other than null.
  func has(_ key: String) -> Bool {
    if case .some(.null) = self[key] { return false }
    return self[key] != nil
  }
}
