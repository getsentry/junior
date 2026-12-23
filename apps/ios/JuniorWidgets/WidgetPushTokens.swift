import Foundation
import JuniorKit
import WidgetKit

/// Sends Junior the WidgetKit push token, so a push can reload the widgets
/// when what they show changes. WidgetKit calls it with the first token and
/// with each new one. A failed send is ignored: the widgets still refresh on
/// their timelines, and the next token tries again.
struct WidgetPushTokens: WidgetPushHandler {
  func pushTokenDidChange(_ pushInfo: WidgetPushInfo, widgets: [WidgetInfo]) {
    guard let client = widgetClient(), let bundleId = Self.appBundleId else { return }
    let token = pushInfo.token.map { String(format: "%02x", $0) }.joined()
    Task {
      _ = try? await client.call(
        .saveApnsToken,
        [
          "kind": "apns_widget", "token": .string(token), "bundleId": .string(bundleId),
          "environment": .string(Self.apnsEnvironment),
        ],
        as: JSONValue.self)
    }
  }

  /// The app's bundle ID, which names the APNs topic of widget pushes
  /// (`<bundle ID>.push-type.widgets`). The extension sits in the app's
  /// `PlugIns` folder.
  private static var appBundleId: String? {
    Bundle(url: Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent())?.bundleIdentifier
  }

  private static var apnsEnvironment: String {
    #if DEBUG
      return "development"
    #else
      return "production"
    #endif
  }
}
