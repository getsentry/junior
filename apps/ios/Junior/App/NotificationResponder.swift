import JuniorState
import UserNotifications

/// Passes taps on pushes, and their answer buttons, to the app. It is the
/// notification center's delegate from launch, also when a button launches
/// the app in the background with no window.
final class NotificationResponder: NSObject, UNUserNotificationCenterDelegate, Sendable {
  private let app: AppModel

  init(app: AppModel) {
    self.app = app
  }

  /// Not the `async` form, which calls the completion handler off the main
  /// thread, where UIKit aborts the app.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let content = response.notification.request.content
    let tap = NotificationTap(userInfo: content.userInfo, action: response.actionIdentifier)
    nonisolated(unsafe) let completionHandler = completionHandler
    Task { @MainActor in
      if let tap { await app.open(tap) }
      completionHandler()
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    if let id = AppModel.inboxItem(ofPush: notification.request.content.userInfo), await app.hasJustRead(id) {
      return []
    }
    return [.banner, .list, .sound]
  }
}
