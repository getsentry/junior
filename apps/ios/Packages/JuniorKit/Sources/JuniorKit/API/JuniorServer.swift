import Foundation

/// The Junior this app talks to. Its public API is the MCP server at
/// `/api/mcp`; the rest of the origin belongs to the web dashboard.
public struct JuniorServer: Equatable, Sendable, Codable {
  public var baseURL: URL

  public init(baseURL: URL) { self.baseURL = baseURL }

  /// The built-in demo (`DemoServer`). The `.invalid` domain never resolves,
  /// so nothing leaves the device.
  public static let demo = JuniorServer(baseURL: URL(string: "https://demo.junior.invalid")!)

  /// Sentry's Junior. Sign in suggests it until the app has signed in to
  /// another server.
  public static let production = JuniorServer(baseURL: URL(string: "https://junior-prod.sentry.dev")!)

  public var isDemo: Bool { self == .demo }

  /// The server that Sign in suggests: this one, or Sentry's Junior after
  /// the demo, which has no sign-in.
  public var signInSuggestion: JuniorServer { isDemo ? .production : self }

  /// Whether `url` is a page of the demo's dashboard, which does not exist.
  public func isDemoPage(_ url: URL?) -> Bool { isDemo && url?.host() == baseURL.host() }

  /// The MCP endpoint, which is also the OAuth resource indicator.
  public var mcpURL: URL { URL(string: "/api/mcp", relativeTo: baseURL)!.absoluteURL }

  /// A dashboard page, for what the app opens on the web.
  public func page(_ path: String) -> URL? { URL(string: path, relativeTo: baseURL)?.absoluteURL }

  /// The path and query of a link to this server, such as a universal link
  /// from Slack, for `WindowModel.open(dashboardPath:)`.
  public func dashboardPath(of url: URL) -> String? {
    guard url.scheme == baseURL.scheme, url.host() == baseURL.host(), url.port == baseURL.port,
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return nil }
    return components.percentEncodedPath + (components.percentEncodedQuery.map { "?\($0)" } ?? "")
  }
}

extension URL {
  /// This link with `web=1`. A Junior server's App Site Association
  /// excludes it, so iOS opens the link in the browser, not in this app.
  public var onWeb: URL {
    guard var components = URLComponents(url: self, resolvingAgainstBaseURL: false) else { return self }
    if components.queryItems?.contains(URLQueryItem(name: "web", value: "1")) == true { return self }
    let query = components.percentEncodedQuery ?? ""
    components.percentEncodedQuery = query.isEmpty ? "web=1" : "\(query)&web=1"
    return components.url ?? self
  }
}
