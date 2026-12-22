import Foundation
import JuniorKit
import UIKit
import UserNotifications

/// Push notifications for Inbox items that wait on you. The app sends Junior
/// its APNs token; a question's push has answer buttons, which
/// JuniorNotifications adds, and a button answers the item without opening
/// the app.
extension AppModel {
  /// Ask to show notifications, and when they are allowed, get the APNs
  /// token. iOS asks the person only the first time.
  public func registerForNotifications() async {
    guard signedIn else { return }
    let center = UNUserNotificationCenter.current()
    guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true else { return }
    UIApplication.shared.registerForRemoteNotifications()
  }

  /// The token that `registerForNotifications` asked for.
  public func saveNotificationToken(_ token: Data) async {
    notificationToken = token
    guard signedIn else { return }
    await sendToken(.saveApnsToken, token, ["kind": "apns"])
  }

  /// Tell Junior that the person read the item, so it does not send the
  /// item's push later. It outlives the screen that calls it.
  public func markInboxItemRead(_ id: InboxItemID) {
    inboxItemReads[id] = Date()
    Task { _ = try? await call(.markInboxItemRead, ["id": .string(id.rawValue)], as: JSONValue.self) }
  }

  /// Whether the person read the item in the last 30 seconds. Its push can
  /// then be one that Junior sent before it knew of the read.
  public func hasJustRead(_ id: InboxItemID) -> Bool {
    inboxItemReads[id].map { Date().timeIntervalSince($0) < 30 } ?? false
  }

  /// The Inbox item that a push opens. A reply's push opens its Thread, so it
  /// has none.
  nonisolated public static func inboxItem(ofPush userInfo: [AnyHashable: Any]) -> InboxItemID? {
    guard let url = userInfo["url"] as? String, let components = URLComponents(string: url),
      components.path.hasSuffix("/inbox"), let id = components.queryItems?.first(where: { $0.name == "item" })?.value
    else { return nil }
    return InboxItemID(rawValue: id)
  }

  /// Answer the item, or open it.
  public func open(_ tap: NotificationTap) async {
    switch tap {
    case .item(let id):
      requestedDashboardPath = "/inbox?item=\(id)"
    case .answer(let id, let fieldId, let label):
      do {
        do {
          try await submitAnswer(id, fieldId: fieldId, label: label)
        } catch JuniorAPIError.offline {
          // The first request after iOS suspended the app can use a connection
          // that has since closed, and URLSession does not resend a POST.
          // Junior accepts the same answer twice.
          try await submitAnswer(id, fieldId: fieldId, label: label)
        }
      } catch {
        await Self.notifyAnswerFailed(id)
      }
    }
  }

  private func submitAnswer(_ id: String, fieldId: String, label: String) async throws {
    _ = try await call(
      .actOnInboxItem,
      [
        "id": .string(id), "action": "submit",
        "answer": .object(["values": .object([fieldId: .array([.string(label)])])]),
      ],
      as: JSONValue.self)
  }

  /// No question text, since a locked device shows no message content.
  nonisolated private static func notifyAnswerFailed(_ id: String) async {
    let content = UNMutableNotificationContent()
    content.title = "Your answer didn't send"
    content.body = "Open Junior to answer."
    content.userInfo = ["tag": id]
    try? await UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "answer-failed:\(id)", content: content, trigger: nil))
  }
}

/// What a tap on a push asks for. The push's `tag` is its Inbox item, and
/// action `answer.<n>` picks choice n of its `question`.
public enum NotificationTap: Sendable, Equatable {
  case item(String)
  case answer(id: String, fieldId: String, label: String)

  public init?(userInfo: [AnyHashable: Any], action: String) {
    guard let id = userInfo["tag"] as? String else { return nil }
    if action == UNNotificationDefaultActionIdentifier {
      self = .item(id)
      return
    }
    guard action.hasPrefix("answer."), let index = Int(action.dropFirst("answer.".count)),
      let question = userInfo["question"] as? [String: Any], let fieldId = question["fieldId"] as? String,
      let options = question["options"] as? [String], options.indices.contains(index)
    else { return nil }
    self = .answer(id: id, fieldId: fieldId, label: options[index])
  }
}
