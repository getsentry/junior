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

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let content = response.notification.request.content
    guard let tap = NotificationTap(userInfo: content.userInfo, action: response.actionIdentifier) else { return }
    await app.open(tap)
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    [.banner, .list, .sound]
  }
}
