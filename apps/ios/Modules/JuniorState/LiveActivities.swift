import ActivityKit
import Foundation
import JuniorKit

/// A Live Activity follows the work of each Thread that you send a message
/// to from the app, until the work ends. Junior pushes its status when a
/// Turn ends; while the app is in front, each read of the Thread updates it.
extension AppModel {
  /// The APNs environment of this build's push tokens.
  private static var apnsEnvironment: String {
    #if DEBUG
      return "development"
    #else
      return "production"
    #endif
  }

  /// Show the Thread as working: start its Live Activity, or update the one
  /// that it has. Does nothing when the person turned Live Activities off.
  public func startLiveActivity(_ threadId: ThreadID, title: String?) {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let state = ThreadActivityAttributes.ContentState(status: ThreadStatus.working.rawValue, title: title)
    if let activity = liveActivity(threadId) {
      Task { await activity.update(ActivityContent(state: state, staleDate: nil)) }
      return
    }
    guard
      let activity = try? Activity<ThreadActivityAttributes>.request(
        attributes: ThreadActivityAttributes(threadId: threadId.rawValue),
        content: ActivityContent(state: state, staleDate: nil), pushType: .token)
    else { return }
    sendPushTokens(of: activity)
  }

  /// Show what a read of the Thread found: update its Live Activity while
  /// it works, or end it.
  public func updateLiveActivity(_ thread: MCPThread, working: Bool) {
    guard let activity = liveActivity(thread.threadId) else { return }
    let state = ThreadActivityAttributes.ContentState(
      status: working ? ThreadStatus.working.rawValue : thread.status.rawValue, title: thread.title)
    let content = ActivityContent(state: state, staleDate: nil)
    Task {
      if working {
        await activity.update(content)
      } else {
        await activity.end(content, dismissalPolicy: .default)
      }
    }
  }

  /// After a launch, send Junior the push tokens of the Live Activities that
  /// the last run started, since a token can change.
  public func resumeLiveActivities() {
    for activity in Activity<ThreadActivityAttributes>.activities {
      sendPushTokens(of: activity)
    }
  }

  /// An ended Live Activity stays on the Lock Screen for a while, so a new
  /// message starts another one.
  private func liveActivity(_ threadId: ThreadID) -> Activity<ThreadActivityAttributes>? {
    Activity<ThreadActivityAttributes>.activities.first {
      $0.attributes.threadId == threadId.rawValue && [.active, .stale].contains($0.activityState)
    }
  }

  /// A failed send is ignored: the app still updates the Live Activity while
  /// it is in front, and the next token tries again.
  private func sendPushTokens(of activity: Activity<ThreadActivityAttributes>) {
    let threadId = activity.attributes.threadId
    Task { [weak self] in
      for await token in activity.pushTokenUpdates {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        _ = try? await self?.call(
          .startLiveActivity,
          ["threadId": .string(threadId), "token": .string(hex), "environment": .string(AppModel.apnsEnvironment)],
          as: StartedLiveActivity.self)
      }
    }
  }
}

/// `startLiveActivity`.
private struct StartedLiveActivity: Decodable, Sendable {
  var threadId: String
}
