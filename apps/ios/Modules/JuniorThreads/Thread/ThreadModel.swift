import JuniorKit
import JuniorState
import Observation
import SwiftUI

/// One Thread through the public API: `getThread` for its state
/// and a cursor to follow it, and `listThreadMessages` for history.
@MainActor
@Observable
final class ThreadModel {
  let threadId: ThreadID
  var state: ThreadState?
  var messages: [MCPMessage] = []
  /// `nextCursor` for older messages, when there are any.
  var olderCursor: HistoryCursor?
  var error: JuniorAPIError?
  var actionError: String?
  var sending = false
  var stopping = false
  /// A refresh failed after the page loaded; the page keeps what it has.
  var refreshFailed = false

  /// Follow position: the `cursor` of the newest read.
  private var cursor: FollowCursor?
  private var refreshing = false
  private var reportedSeq: MessageSeq = -1

  init(threadId: ThreadID) {
    self.threadId = threadId
  }

  var thread: MCPThread? { state?.thread }

  /// Polls fast while a Turn runs, messages wait, or a parked Turn waits for
  /// the viewer to connect an account.
  var isLive: Bool {
    thread?.turnActive == true || !(state?.pendingMessages.isEmpty ?? true) || state?.authorization != nil
  }

  /// Pending messages that the transcript does not show yet.
  var queued: [PendingMessage] { unreadPending(state?.pendingMessages ?? [], transcript: messages) }

  private var id: JSONValue { .string(threadId.rawValue) }

  /// Open: the state, and the newest page of messages.
  func open(_ app: AppModel) async {
    do {
      async let opened = app.call(
        .getThread, ["threadId": id, "includeReasoning": true], as: ThreadState.self)
      async let page = app.call(
        .listThreadMessages, ["threadId": id, "limit": 30], as: MessagePage.self)
      let (state, newest) = try await (opened, page)
      self.state = state
      cursor = state.cursor
      messages = mergeMessages(messages, newest.messages)
      olderCursor = newest.nextCursor
      error = nil
      refreshFailed = false
      rebuild()
      followLiveActivity(app)
      await markRead(app)
    } catch let error as JuniorAPIError {
      if state == nil { self.error = error } else { refreshFailed = true }
    } catch {}
  }

  /// Read what came after the cursor, page by page while `hasMore` is set.
  func refresh(_ app: AppModel) async {
    guard !refreshing else { return }
    guard let start = cursor else { return await open(app) }
    refreshing = true
    defer { refreshing = false }
    var after = start
    do {
      for _ in 0..<5 {
        let next = try await app.call(
          .getThread, ["threadId": id, "after": .string(after.rawValue), "includeReasoning": true],
          as: ThreadState.self)
        messages = mergeMessages(messages, next.messages ?? [])
        // The thread and its summary come with every read.
        state = next
        after = next.cursor
        if next.hasMore != true { break }
      }
      cursor = after
      refreshFailed = false
      rebuild()
      followLiveActivity(app)
      await markRead(app)
    } catch JuniorAPIError.tool {
      // The cursor stopped working (the transcript was replaced); start over.
      cursor = nil
      await open(app)
    } catch {
      refreshFailed = true
    }
  }

  /// The page of messages before the oldest one loaded.
  func loadEarlier(_ app: AppModel) async {
    guard let before = olderCursor else { return }
    do {
      let page = try await app.call(
        .listThreadMessages, ["threadId": id, "before": .string(before.rawValue), "limit": 30],
        as: MessagePage.self)
      messages = mergeMessages(messages, page.messages)
      olderCursor = page.nextCursor
      rebuild()
    } catch {
      // Scrolling away from the top cancels the load; that is no failure.
      if !Task.isCancelled { actionError = "Could not load earlier messages." }
    }
  }

  private func followLiveActivity(_ app: AppModel) {
    guard let state else { return }
    app.followLiveActivity(state.thread, working: state.isWorking, reasoning: state.reasoning)
  }

  /// The page opens at the newest message, so reading it marks it read.
  private func markRead(_ app: AppModel) async {
    guard let newest = messages.last?.seq, newest > reportedSeq else { return }
    struct Read: Decodable, Sendable { var lastReadSeq: MessageSeq }
    // A failed report only leaves the Thread unread elsewhere.
    if let read = try? await app.call(
      .markThreadRead, ["threadId": id, "lastReadSeq": .number(Double(newest.rawValue))], as: Read.self)
    {
      reportedSeq = max(reportedSeq, read.lastReadSeq)
    }
  }

  private(set) var rows: [TranscriptRow] = []

  /// Parsed Markdown per message, so polls do not re-parse every row.
  private(set) var messageBlocks: [MessageSeq: [MarkdownBlock]] = [:]
  @ObservationIgnored private var parsedByText: [String: [MarkdownBlock]] = [:]

  private func rebuild() {
    rows = transcriptRows(messages)
    var blocks: [MessageSeq: [MarkdownBlock]] = [:]
    var kept: [String: [MarkdownBlock]] = [:]
    for case .message(let message) in rows where !message.displayText.isEmpty {
      let parsed = parsedByText[message.displayText] ?? parseMarkdown(message.displayText)
      kept[message.displayText] = parsed
      blocks[message.seq] = parsed
    }
    parsedByText = kept
    messageBlocks = blocks
  }

  /// The draft's idempotency key. A retry after a timeout reuses it, so
  /// Junior keeps one message; it changes only after a send succeeds.
  private var draftKey = IdempotencyKey(rawValue: UUID().uuidString)

  /// `sendThreadMessage`, after the upload of its `files`. `interrupt` joins the
  /// running Turn at its next safe step instead of waiting for it. Returns
  /// false when it failed; the composer keeps the text and the files.
  func send(_ message: String, files: [AttachmentFile] = [], interrupt: Bool, app: AppModel) async -> Bool {
    sending = true
    defer { sending = false }
    do {
      var arguments: [String: JSONValue] = [
        "threadId": id, "message": .string(message), "idempotencyKey": .string(draftKey.rawValue),
        "delivery": interrupt ? "interrupt" : "defer",
      ]
      if !files.isEmpty {
        let ids = try await app.upload(files, threadId: threadId, idempotencyKey: draftKey)
        arguments["uploadIds"] = .array(ids.map { .string($0.rawValue) })
      }
      let accepted = try await app.call(.sendThreadMessage, arguments, as: AcceptedMessage.self)
      draftKey = IdempotencyKey(rawValue: UUID().uuidString)
      actionError = nil
      if let pending = accepted.pendingMessages { state?.pendingMessages = pending }
      if let authorization = accepted.authorization { state?.authorization = authorization }
      if let thread { app.followLiveActivity(thread, working: true) }
      await refresh(app)
      return true
    } catch {
      actionError = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      return false
    }
  }

  /// Answer a question from its card. The first answer closes it for
  /// everyone, so a failure reads the newest messages: the card then shows an
  /// answer that came first. Returns false when it failed.
  func answer(_ question: MessageQuestion, with answer: QuestionAnswer, app: AppModel) async -> Bool {
    do {
      let item = try await app.call(
        .actOnInboxItem, answer.arguments(itemId: question.itemId), as: AnsweredItem.self)
      messages = showing([question.answered(answer, by: item.answeredByName)], in: messages)
      rebuild()
      app.didWrite()
      await refresh(app)
      return true
    } catch {
      if let newest = try? await app.call(
        .listThreadMessages, ["threadId": id, "limit": 30], as: MessagePage.self)
      {
        messages = mergeMessages(messages, newest.messages)
        rebuild()
      }
      return false
    }
  }

  /// `stopThread`: stop the running Turn and drop waiting messages.
  func stop(_ app: AppModel) async {
    struct Stopped: Decodable, Sendable { var status: String }
    stopping = true
    defer { stopping = false }
    do {
      _ = try await app.call(.stopThread, ["threadId": id], as: Stopped.self)
      await refresh(app)
    } catch {
      actionError = (error as? JuniorAPIError)?.localizedDescription ?? "Could not stop."
    }
  }

  /// `cancelQueuedMessages`: drop waiting messages; the Turn continues.
  func cancelQueued(_ app: AppModel) async {
    struct Cancelled: Decodable, Sendable { var cancelledCount: Int }
    do {
      _ = try await app.call(.cancelQueuedMessages, ["threadId": id], as: Cancelled.self)
      await refresh(app)
    } catch {
      actionError = (error as? JuniorAPIError)?.localizedDescription ?? "Could not cancel."
    }
  }

  /// A write from the menu, then a refresh. Returns false when it failed.
  /// The route gets this Thread's id as `threadId` unless
  /// `withThreadId` is false, for a route that names it in its arguments.
  @discardableResult
  func write<Result: Decodable & Sendable>(
    _ route: RESTRoute, _ arguments: [String: JSONValue], as type: Result.Type, app: AppModel,
    withThreadId: Bool = true
  ) async -> Bool {
    do {
      let arguments = withThreadId ? arguments.merging(["threadId": id]) { a, _ in a } : arguments
      _ = try await app.call(route, arguments, as: type)
      actionError = nil
      app.didWrite()
      await refresh(app)
      return true
    } catch {
      actionError = (error as? JuniorAPIError)?.localizedDescription ?? "Could not save."
      return false
    }
  }

  /// The transcript as Markdown, for "Copy as Markdown".
  func markdown(agentName: String) -> String {
    var lines = ["# \(thread?.title ?? "Thread")", ""]
    for case .message(let message) in rows {
      lines.append("**\(message.isAssistant ? agentName : message.author ?? "User")**")
      lines.append("")
      lines.append(message.displayText)
      lines.append("")
    }
    return lines.joined(separator: "\n")
  }
}
