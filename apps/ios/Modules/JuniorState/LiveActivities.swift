import ActivityKit
import BackgroundTasks
import Foundation
import JuniorKit
import UserNotifications

/// A Live Activity shows the work of each Thread that you follow: one that
/// you turned on in Thread details, each run of an Automation that you
/// turned on, or a pinned Thread when Settings shows pinned Threads. The
/// choices live on Junior, so the web dashboard sets them too. Junior
/// starts the Live Activity with a push when the work starts, pushes its
/// latest reasoning while it runs, and pushes its status when a Turn ends.
/// It stays while Junior waits for you, so your answer shows work again;
/// while the app is in front, each read of the Thread or the home list
/// updates it. When no push comes, for example because Junior is down, a
/// background refresh at the stale date reads the Thread, and ends the Live
/// Activity when Junior cannot be reached.
extension AppModel {
  /// The background refresh task of `checkLiveActivities`, which Info.plist
  /// permits (`BGTaskSchedulerPermittedIdentifiers`).
  private static var liveActivityCheckTask: String {
    "\(Bundle.main.bundleIdentifier ?? "io.sentry.junior").live-activities"
  }

  /// The APNs environment of this build's push tokens.
  private static var apnsEnvironment: String {
    #if DEBUG
      return "development"
    #else
      return "production"
    #endif
  }

  /// At launch, before `observeLiveActivities`: iOS aborts the app when it
  /// schedules a task that has no handler. SwiftUI's `backgroundTask` adds
  /// its handler only after `App.init`.
  public func registerLiveActivityCheck() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.liveActivityCheckTask, using: .main) { [self] task in
      nonisolated(unsafe) let task = task
      MainActor.assumeIsolated {
        let check = Task {
          await checkLiveActivities()
          task.setTaskCompleted(success: !Task.isCancelled)
        }
        task.expirationHandler = { @Sendable in check.cancel() }
      }
    }
  }

  /// At launch: send Junior the push-to-start token, and the update token
  /// of each Live Activity, also one that a push started while the app was
  /// not running.
  public func observeLiveActivities() {
    for activity in Activity<ThreadActivityAttributes>.activities {
      sendPushTokens(of: activity)
    }
    Task { [weak self] in
      for await activity in Activity<ThreadActivityAttributes>.activityUpdates {
        self?.sendPushTokens(of: activity)
      }
    }
    Task { [weak self] in _ = try? await self?.liveActivitySettings() }
    Task { [weak self] in
      for await token in Activity<ThreadActivityAttributes>.pushToStartTokenUpdates {
        await self?.sendToken(.saveApnsToken, token, ["kind": "apns_live_activity_start"])
      }
    }
  }

  /// Show what a read of the Thread found: update its Live Activity while it
  /// works or waits for you, or end it. A read with no `reasoning`, such as
  /// the home list, keeps the reasoning that shows. A read does not say
  /// whether your question is still open, so "Waiting on you" stays until work
  /// starts, the Thread stops, or Junior pushes that you closed the question.
  public func followLiveActivity(_ thread: MCPThread, working: Bool, reasoning: String? = nil) {
    Task { await showLiveActivity(thread, working: working, reasoning: reasoning) }
  }

  private func showLiveActivity(_ thread: MCPThread, working: Bool, reasoning: String? = nil) async {
    guard let shown = liveActivity(thread.threadId)?.content.state else { return }
    if shown.waitingOnYou == true, !working, thread.status != .stopped { return }
    let live = working || thread.status == .needsInput
    if live { scheduleLiveActivityCheck() }
    let state = ThreadActivityAttributes.ContentState(
      status: working ? ThreadStatus.working.rawValue : thread.status.rawValue, title: thread.title,
      reasoning: working ? reasoning.map(Self.reasoningPreview) : nil)
    let staleDate = live ? Date().addingTimeInterval(TimeInterval(liveActivityStaleMinutes * 60)) : nil
    let content = ActivityContent(state: state, staleDate: staleDate)
    await Self.show(content, threadId: thread.threadId.rawValue, ending: !live)
  }

  /// One short line of plain text, like the preview that Junior pushes, since
  /// iOS refuses content larger than 4 KB.
  nonisolated private static func reasoningPreview(_ reasoning: String) -> String {
    let text = plainText(fromMarkdown: reasoning).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return text.count > 180 ? "\(text.prefix(179))…" : text
  }

  /// Off the main actor, since an `Activity` is not `Sendable`: it looks the
  /// Live Activity up again instead of taking it from the caller.
  nonisolated private static func show(
    _ content: ActivityContent<ThreadActivityAttributes.ContentState>, threadId: String, ending: Bool
  ) async {
    guard let activity = activeLiveActivity(threadId) else { return }
    if ending {
      await activity.end(content, dismissalPolicy: .default)
    } else {
      var state = content.state
      if state.status == ThreadStatus.working.rawValue {
        state.reasoning = state.reasoning ?? activity.content.state.reasoning
      }
      await activity.update(ActivityContent(state: state, staleDate: content.staleDate))
    }
  }

  /// An ended Live Activity stays on the Lock Screen for a while, so new
  /// work starts another one.
  private func liveActivity(_ threadId: ThreadID) -> Activity<ThreadActivityAttributes>? {
    Self.activeLiveActivity(threadId.rawValue)
  }

  nonisolated private static func activeLiveActivity(_ threadId: String) -> Activity<ThreadActivityAttributes>? {
    Activity<ThreadActivityAttributes>.activities.first {
      $0.attributes.threadId == threadId && [.active, .stale].contains($0.activityState)
    }
  }

  private func sendPushTokens(of activity: Activity<ThreadActivityAttributes>) {
    let threadId = activity.attributes.threadId
    scheduleLiveActivityCheck()
    Task { [weak self] in
      for await token in activity.pushTokenUpdates {
        await self?.sendToken(.startLiveActivity, token, ["threadId": .string(threadId)])
      }
    }
  }

  /// iOS picks when the refresh runs, at the earliest `date`, or when work
  /// that updates now goes stale. A new request replaces the one before.
  private func scheduleLiveActivityCheck(at date: Date? = nil) {
    let request = BGAppRefreshTaskRequest(identifier: Self.liveActivityCheckTask)
    request.earliestBeginDate = date ?? Date().addingTimeInterval(TimeInterval(liveActivityStaleMinutes * 60))
    try? BGTaskScheduler.shared.submit(request)
  }

  /// The background refresh: for each Live Activity that still shows work, or
  /// that Junior waits for you, past its stale date, read its Thread to update
  /// or end it. When Junior cannot be reached, no push will end it either, so
  /// it ends as unreachable and, when notifications are on, a notification
  /// says so.
  private func checkLiveActivities() async {
    let now = Date()
    var nextCheck: Date?
    for activity in Self.openLiveActivities() {
      if let staleDate = activity.staleDate, staleDate > now {
        nextCheck = min(nextCheck ?? staleDate, staleDate)
        continue
      }
      do {
        let state = try await call(
          .getThread, ["threadId": .string(activity.threadId), "includeReasoning": true], as: ThreadState.self)
        await showLiveActivity(state.thread, working: state.isWorking, reasoning: state.reasoning)
      } catch is JuniorAPIError {
        let content = ActivityContent(
          state: ThreadActivityAttributes.ContentState(status: Self.unreachableStatus, title: activity.title),
          staleDate: nil)
        await Self.show(content, threadId: activity.threadId, ending: true)
        await Self.notifyUnreachable(activity.threadId)
      } catch {}
    }
    if let nextCheck { scheduleLiveActivityCheck(at: nextCheck) }
  }

  /// The status that the widget shows as "Couldn't reach Junior".
  private static let unreachableStatus = "unreachable"

  /// A stale Live Activity counts as past its stale date.
  nonisolated private static func openLiveActivities() -> [(threadId: String, title: String?, staleDate: Date?)] {
    Activity<ThreadActivityAttributes>.activities.compactMap { activity in
      let content = activity.content
      let open = [ThreadStatus.working.rawValue, ThreadStatus.needsInput.rawValue]
      guard [.active, .stale].contains(activity.activityState), open.contains(content.state.status)
      else { return nil }
      let staleDate = activity.activityState == .stale ? Date.distantPast : content.staleDate
      return (threadId: activity.attributes.threadId, title: content.state.title, staleDate: staleDate)
    }
  }

  /// No Thread title, since a locked device shows no message content.
  nonisolated private static func notifyUnreachable(_ threadId: String) async {
    let center = UNUserNotificationCenter.current()
    let status = await center.notificationSettings().authorizationStatus
    guard [.authorized, .provisional, .ephemeral].contains(status) else { return }
    let content = UNMutableNotificationContent()
    content.title = "Couldn't reach Junior"
    content.body = "A thread that you follow may have stopped. Open Junior to check."
    content.threadIdentifier = threadId
    try? await center.add(
      UNNotificationRequest(identifier: "live-activity-unreachable:\(threadId)", content: content, trigger: nil))
  }

  /// Save a push token with this build's bundle ID and APNs environment. A
  /// failed send is ignored: the next token, or the next launch, tries again.
  func sendToken(_ route: RESTRoute, _ token: Data, _ arguments: [String: JSONValue]) async {
    guard let bundleId = Bundle.main.bundleIdentifier else { return }
    let hex = token.map { String(format: "%02x", $0) }.joined()
    _ = try? await call(
      route,
      arguments.merging([
        "token": .string(hex), "bundleId": .string(bundleId), "environment": .string(Self.apnsEnvironment),
      ]) { _, new in new },
      as: JSONValue.self)
  }

  /// Whether a Live Activity shows the work of the Thread (`enabled`), and
  /// whether it shows because the Thread is pinned (`pinned`).
  public func threadLiveActivity(_ threadId: ThreadID) async throws -> ThreadLiveActivityChoice {
    try await call(.getThreadLiveActivity, ["threadId": .string(threadId.rawValue)], as: ThreadLiveActivityChoice.self)
  }

  public func setThreadLiveActivity(_ threadId: ThreadID, enabled: Bool) async throws -> ThreadLiveActivityChoice {
    try await call(
      .setThreadLiveActivity, ["threadId": .string(threadId.rawValue), "enabled": .bool(enabled)],
      as: ThreadLiveActivityChoice.self)
  }

  public func automationLiveActivity(_ id: String) async throws -> Bool {
    try await call(.getAutomationLiveActivity, ["id": .string(id)], as: EnabledLiveActivity.self).enabled
  }

  public func setAutomationLiveActivity(_ id: String, enabled: Bool) async throws -> Bool {
    try await call(
      .setAutomationLiveActivity, ["id": .string(id), "enabled": .bool(enabled)], as: EnabledLiveActivity.self
    ).enabled
  }

  public func liveActivitySettings() async throws -> LiveActivitySettings {
    let settings = try await call(.getLiveActivitySettings, as: LiveActivitySettings.self)
    liveActivityStaleMinutes = settings.staleMinutes
    return settings
  }

  /// Save the settings that `changes` names, such as `pinnedThreads` or
  /// `staleMinutes`.
  public func saveLiveActivitySettings(_ changes: [String: JSONValue]) async throws -> LiveActivitySettings {
    let settings = try await call(.saveLiveActivitySettings, changes, as: LiveActivitySettings.self)
    liveActivityStaleMinutes = settings.staleMinutes
    return settings
  }
}

/// `getThreadLiveActivity`.
public struct ThreadLiveActivityChoice: Decodable, Sendable, Equatable {
  public var enabled: Bool
  public var pinned: Bool
}

private struct EnabledLiveActivity: Decodable, Sendable {
  var enabled: Bool
}

/// `getLiveActivitySettings`: whether a Live Activity shows each pinned
/// Thread, and after how many minutes with no update it shows as stale.
public struct LiveActivitySettings: Decodable, Sendable, Equatable {
  public var pinnedThreads: Bool
  public var staleMinutes: Int
}
