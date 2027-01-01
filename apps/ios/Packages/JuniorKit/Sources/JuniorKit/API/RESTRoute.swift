import Foundation

/// A route of Junior's REST API that the app calls, by the name of the
/// server operation that serves it.
public enum RESTRoute: String, Sendable, CaseIterable {
  case getCurrentUser
  case listThreads, getThread, listThreadMessages, markThreadRead
  case createThread, sendThreadMessage, createAttachmentUpload
  case stopThread, cancelQueuedMessages, archiveThreads, pinThread, updateThread, leaveThread
  case startLiveActivity, saveApnsToken, deleteApnsToken
  case getNotificationSettings, saveNotificationSchedule, deletePushDevice, sendTestNotification
  case getThreadLiveActivity, setThreadLiveActivity, getAutomationLiveActivity, setAutomationLiveActivity
  case getLiveActivitySettings, saveLiveActivitySettings
  case searchInboxItems, countInboxItems, getInboxItem, actOnInboxItem
  case searchAutomations, getAutomation, listAutomationExecutions
  case listSpaces, createSpace

  var method: String {
    switch self {
    case .createThread, .sendThreadMessage, .createAttachmentUpload, .stopThread, .archiveThreads,
      .startLiveActivity, .saveApnsToken, .sendTestNotification, .actOnInboxItem, .createSpace:
      "POST"
    case .markThreadRead, .setThreadLiveActivity, .setAutomationLiveActivity, .saveLiveActivitySettings,
      .saveNotificationSchedule:
      "PUT"
    case .pinThread, .updateThread: "PATCH"
    case .cancelQueuedMessages, .leaveThread, .deleteApnsToken, .deletePushDevice: "DELETE"
    default: "GET"
    }
  }

  /// Each `:name` segment takes the argument of that name.
  var path: String {
    switch self {
    case .getCurrentUser: "/api/people/me"
    case .listThreads, .createThread: "/api/threads"
    case .getThread: "/api/threads/:threadId/state"
    case .listThreadMessages, .sendThreadMessage: "/api/threads/:threadId/messages"
    case .markThreadRead: "/api/threads/:threadId/read-position"
    case .createAttachmentUpload: "/api/attachment-uploads"
    case .stopThread: "/api/threads/:threadId/stop"
    case .cancelQueuedMessages: "/api/threads/:threadId/queued-messages"
    case .archiveThreads: "/api/threads/archive"
    case .pinThread: "/api/threads/:threadId/pin"
    case .updateThread: "/api/threads/:threadId"
    case .leaveThread: "/api/threads/:threadId/participants/me"
    case .startLiveActivity: "/api/threads/:threadId/live-activities"
    case .saveApnsToken, .deleteApnsToken: "/api/notifications/apns-tokens"
    case .getNotificationSettings: "/api/notifications"
    case .saveNotificationSchedule: "/api/notifications/schedule"
    case .deletePushDevice: "/api/notifications/devices/:id"
    case .sendTestNotification: "/api/notifications/test"
    case .getThreadLiveActivity, .setThreadLiveActivity: "/api/threads/:threadId/live-activity"
    case .getAutomationLiveActivity, .setAutomationLiveActivity: "/api/automations/:id/live-activity"
    case .getLiveActivitySettings, .saveLiveActivitySettings: "/api/live-activities/settings"
    case .searchInboxItems: "/api/inbox-items"
    case .countInboxItems: "/api/inbox-items/count"
    case .getInboxItem: "/api/inbox-items/:id"
    case .actOnInboxItem: "/api/inbox-items/:id/actions"
    case .searchAutomations: "/api/automations"
    case .getAutomation: "/api/automations/:id"
    case .listAutomationExecutions: "/api/automations/:id/executions"
    case .listSpaces, .createSpace: "/api/spaces"
    }
  }

  /// The path arguments of a request to this route, or nil for another
  /// route.
  func match(method: String, path: String) -> [String: JSONValue]? {
    guard method == self.method else { return nil }
    let template = self.path.split(separator: "/", omittingEmptySubsequences: false)
    let segments = path.split(separator: "/", omittingEmptySubsequences: false)
    guard template.count == segments.count else { return nil }
    var arguments: [String: JSONValue] = [:]
    for (expected, segment) in zip(template, segments) {
      if expected.hasPrefix(":") {
        arguments[String(expected.dropFirst())] = .string(segment.removingPercentEncoding ?? String(segment))
      } else if expected != segment {
        return nil
      }
    }
    return arguments
  }

  /// How many `:name` segments the path has.
  var parameterCount: Int { path.split(separator: "/").filter { $0.hasPrefix(":") }.count }

  /// The request of one call. Path arguments fill the path. A GET sends the
  /// other arguments as the query, and other methods as the JSON body.
  func request(base: URL, arguments: [String: JSONValue]) throws -> URLRequest {
    var remaining = arguments
    var segments: [String] = []
    for segment in path.split(separator: "/", omittingEmptySubsequences: false) {
      guard segment.hasPrefix(":") else {
        segments.append(String(segment))
        continue
      }
      let name = String(segment.dropFirst())
      guard let value = remaining.removeValue(forKey: name)?.queryText else {
        throw JuniorAPIError.decoding("\(path) needs \(name).")
      }
      segments.append(formEncode(value))
    }
    var components = URLComponents(url: base, resolvingAgainstBaseURL: false)!
    components.percentEncodedPath = segments.joined(separator: "/")
    components.percentEncodedQuery = nil
    if method == "GET" {
      let query = remaining.sorted { $0.key < $1.key }.compactMap { key, value in
        value.queryText.map { "\(formEncode(key))=\(formEncode($0))" }
      }
      if !query.isEmpty { components.percentEncodedQuery = query.joined(separator: "&") }
    }
    var request = URLRequest(url: components.url!)
    request.httpMethod = method
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if method != "GET" {
      request.httpBody = try JSONEncoder().encode(JSONValue.object(remaining))
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    return request
  }
}

extension JSONValue {
  /// The value as a path segment or query value, or nil for one that has
  /// none.
  var queryText: String? {
    switch self {
    case .string(let value): value
    case .number, .bool: jsonText
    case .null, .array, .object: nil
    }
  }
}
