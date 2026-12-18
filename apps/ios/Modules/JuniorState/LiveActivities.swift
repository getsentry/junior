import ActivityKit
import Foundation
import JuniorKit

/// A Live Activity shows the work of each Thread that you follow: one that
/// you turned on in Thread details, each run of an Automation that you
/// turned on, or a pinned Thread when Settings shows pinned Threads. The
/// choices live on Junior, so the web dashboard sets them too. Junior starts
/// the Live Activity with a push when the work starts, and pushes its status
/// when a Turn ends; while the app is in front, each read of the Thread or
/// the home list updates it.
extension AppModel {
  /// The APNs environment of this build's push tokens.
  private static var apnsEnvironment: String {
    #if DEBUG
      return "development"
    #else
      return "production"
    #endif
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

  /// Show what a read of the Thread found: update its Live Activity while
  /// it works, or end it.
  public func followLiveActivity(_ thread: MCPThread, working: Bool) {
    guard liveActivity(thread.threadId) != nil else { return }
    let state = ThreadActivityAttributes.ContentState(
      status: working ? ThreadStatus.working.rawValue : thread.status.rawValue, title: thread.title)
    let staleDate = working ? Date().addingTimeInterval(TimeInterval(liveActivityStaleMinutes * 60)) : nil
    let content = ActivityContent(state: state, staleDate: staleDate)
    let threadId = thread.threadId.rawValue
    Task { await Self.show(content, threadId: threadId, ending: !working) }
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
      await activity.update(content)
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
    Task { [weak self] in
      for await token in activity.pushTokenUpdates {
        await self?.sendToken(.startLiveActivity, token, ["threadId": .string(threadId)])
      }
    }
  }

  /// A failed send is ignored: the app still updates the Live Activity while
  /// it is in front, and the next token tries again.
  private func sendToken(_ route: RESTRoute, _ token: Data, _ arguments: [String: JSONValue]) async {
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
