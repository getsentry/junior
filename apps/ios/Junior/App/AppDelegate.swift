import JuniorState
import UIKit

/// Gets the APNs token that `registerForNotifications` asks for.
final class AppDelegate: NSObject, UIApplicationDelegate {
  var app: AppModel?

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    guard let app else { return }
    Task { await app.saveNotificationToken(deviceToken) }
  }
}
