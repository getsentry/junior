import Foundation

/// The REST route that serves one tool for a sign-in to the REST API.
struct RESTRoute: Sendable {
  var method: String
  /// Each `:name` segment takes the argument of that name.
  var path: String
  /// The key that the MCP result puts the response under, such as `item`.
  var resultKey: String?

  init(_ method: String, _ path: String, resultKey: String? = nil) {
    self.method = method
    self.path = path
    self.resultKey = resultKey
  }

  /// The route of each tool that the app calls on the REST API.
  static let routes: [String: RESTRoute] = [
    "getCurrentUser": RESTRoute("GET", "/api/people/me"),
    "getThread": RESTRoute("GET", "/api/threads/:threadId/state"),
    "listThreadMessages": RESTRoute("GET", "/api/threads/:threadId/messages"),
    "searchThreads": RESTRoute("GET", "/api/threads"),
    "markThreadRead": RESTRoute("PUT", "/api/threads/:threadId/read-position"),
    "stopThread": RESTRoute("POST", "/api/threads/:threadId/stop"),
    "cancelQueuedMessages": RESTRoute("DELETE", "/api/threads/:threadId/queued-messages"),
    "archiveThreads": RESTRoute("POST", "/api/threads/archive"),
    "pinThread": RESTRoute("PATCH", "/api/threads/:threadId/pin"),
    "updateThread": RESTRoute("PATCH", "/api/threads/:threadId"),
    "createThread": RESTRoute("POST", "/api/threads"),
    "sendMessage": RESTRoute("POST", "/api/threads/:threadId/messages"),
    "createAttachmentUpload": RESTRoute("POST", "/api/attachment-uploads"),
    "searchInboxItems": RESTRoute("GET", "/api/inbox-items"),
    "countInboxItems": RESTRoute("GET", "/api/inbox-items/count"),
    "getInboxItem": RESTRoute("GET", "/api/inbox-items/:id", resultKey: "item"),
    "searchAutomations": RESTRoute("GET", "/api/automations"),
    "getAutomation": RESTRoute("GET", "/api/automations/:id"),
    "listAutomationExecutions": RESTRoute("GET", "/api/automations/:id/executions"),
  ]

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
