import UserNotifications

/// Runs before iOS shows a push. It gives a question its answer buttons and
/// removes the pushes of items that closed (`close`). The buttons answer only
/// after Face ID, since they answer as you.
final class NotificationService: UNNotificationServiceExtension {
  /// The prefix of the categories that `questionCategory` makes.
  private static let questionPrefix = "question."

  override func didReceive(
    _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    let request = Unchecked(value: request)
    let contentHandler = Unchecked(value: contentHandler)
    Task { contentHandler.value(await Self.prepared(request.value)) }
  }

  private static func prepared(_ request: UNNotificationRequest) async -> UNNotificationContent {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return request.content }
    let center = UNUserNotificationCenter.current()
    let delivered = await center.deliveredNotifications()
    if let close = content.userInfo["close"] as? [String], !close.isEmpty {
      let closed = delivered.filter { ($0.request.content.userInfo["tag"] as? String).map { close.contains($0) } ?? false }
      center.removeDeliveredNotifications(withIdentifiers: closed.map(\.request.identifier))
    }
    if let options = (content.userInfo["question"] as? [String: Any])?["options"] as? [String], !options.isEmpty {
      let category = questionCategory(options)
      let inUse = Set(delivered.map(\.request.content.categoryIdentifier))
      let kept = await center.notificationCategories().filter {
        !$0.identifier.hasPrefix(questionPrefix) || inUse.contains($0.identifier)
      }
      center.setNotificationCategories(kept.union([category]))
      // iOS saves the categories after the call returns. A read waits for
      // the save, so the push shows its buttons.
      _ = await center.notificationCategories()
      content.categoryIdentifier = category.identifier
    }
    return content
  }

  /// One category for each set of choices. Action `answer.<n>` picks
  /// choice n (`NotificationAnswer` in the app).
  private static func questionCategory(_ options: [String]) -> UNNotificationCategory {
    let actions = options.enumerated().map { index, label in
      UNNotificationAction(identifier: "answer.\(index)", title: label, options: [.authenticationRequired])
    }
    return UNNotificationCategory(
      identifier: questionPrefix + options.joined(separator: "\u{1F}"), actions: actions, intentIdentifiers: [],
      hiddenPreviewsBodyPlaceholder: "Junior needs you", options: [])
  }
}

/// The system calls the extension on one thread and waits for the handler,
/// so the request and the handler may cross into the task.
private struct Unchecked<Value>: @unchecked Sendable {
  let value: Value
}
