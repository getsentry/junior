import Foundation

/// A REST route that the app calls for a sign-in to the REST API.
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

  /// The runs of one Automation, which `getAutomation` reads with it.
  static let automationExecutions = RESTRoute("GET", "/api/automations/:id/executions")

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
