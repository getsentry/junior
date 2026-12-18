import ActivityKit
import Foundation
import JuniorKit

/// A Live Activity shows the work of each Thread that you track: one that
/// you turned on in Thread details, or a pinned one when Settings tracks
/// pinned Threads. It starts when the app sees the Thread work, and ends
/// when the work ends. Junior pushes its status when a Turn ends; while the
/// app is in front, each read of the Thread or the home list updates it.
extension AppModel {
  /// The APNs environment of this build's push tokens.
  private static var apnsEnvironment: String {
    #if DEBUG
      return "development"
    #else
      return "production"
    #endif
  }

  public func tracksLiveActivity(_ thread: MCPThread) -> Bool {
    liveActivityThreads.contains(thread.threadId.rawValue) || (tracksPinnedThreads && thread.pinnedAt != nil)
  }

  /// Track the Thread with a Live Activity, or stop: that ends its Live
  /// Activity at once.
  public func setTracksLiveActivity(_ thread: MCPThread, _ tracks: Bool, working: Bool) {
    if tracks {
      liveActivityThreads.insert(thread.threadId.rawValue)
    } else {
      liveActivityThreads.remove(thread.threadId.rawValue)
    }
    followLiveActivity(thread, working: working)
  }

  /// Show what a read of the Thread found: start a Live Activity when a
  /// tracked Thread works, update it while it works, and end it when the
  /// work ends or you stop tracking the Thread. Starts nothing when the
  /// person turned Live Activities off in iOS Settings.
  public func followLiveActivity(_ thread: MCPThread, working: Bool) {
    let tracked = tracksLiveActivity(thread)
    let state = ThreadActivityAttributes.ContentState(
      status: working ? ThreadStatus.working.rawValue : thread.status.rawValue, title: thread.title)
    let content = ActivityContent(state: state, staleDate: nil)
    let threadId = thread.threadId.rawValue
    if liveActivity(thread.threadId) != nil {
      let ending: Ending? = !tracked ? .now : working ? nil : .afterAWhile
      Task { await Self.show(content, threadId: threadId, ending: ending) }
      return
    }
    guard working, tracked, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    guard
      let activity = try? Activity<ThreadActivityAttributes>.request(
        attributes: ThreadActivityAttributes(threadId: threadId), content: content, pushType: .token)
    else { return }
    sendPushTokens(of: activity)
  }

  /// When an ended Live Activity leaves the Lock Screen.
  private enum Ending: Sendable {
    case now, afterAWhile
  }

  /// Off the main actor, since an `Activity` is not `Sendable`: it looks the
  /// Live Activity up again instead of taking it from the caller.
  nonisolated private static func show(
    _ content: ActivityContent<ThreadActivityAttributes.ContentState>, threadId: String, ending: Ending?
  ) async {
    guard let activity = activeLiveActivity(threadId) else { return }
    switch ending {
    case nil: await activity.update(content)
    case .afterAWhile: await activity.end(content, dismissalPolicy: .default)
    case .now: await activity.end(content, dismissalPolicy: .immediate)
    }
  }

  /// After a launch, send Junior the push tokens of the Live Activities that
  /// the last run started, since a token can change.
  public func resumeLiveActivities() {
    for activity in Activity<ThreadActivityAttributes>.activities {
      sendPushTokens(of: activity)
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

  /// A failed send is ignored: the app still updates the Live Activity while
  /// it is in front, and the next token tries again.
  private func sendPushTokens(of activity: Activity<ThreadActivityAttributes>) {
    let threadId = activity.attributes.threadId
    guard let bundleId = Bundle.main.bundleIdentifier else { return }
    Task { [weak self] in
      for await token in activity.pushTokenUpdates {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        _ = try? await self?.call(
          .startLiveActivity,
          [
            "threadId": .string(threadId), "token": .string(hex), "bundleId": .string(bundleId),
            "environment": .string(AppModel.apnsEnvironment),
          ],
          as: StartedLiveActivity.self)
      }
    }
  }
}

/// `startLiveActivity`.
private struct StartedLiveActivity: Decodable, Sendable {
  var threadId: String
}
