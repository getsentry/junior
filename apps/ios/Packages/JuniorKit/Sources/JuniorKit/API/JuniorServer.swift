import Foundation

/// The Junior this app talks to: its REST API at `/api`, or the MCP server
/// at `/api/mcp` on a Junior without the REST API.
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

  /// The MCP endpoint, which is also its OAuth resource indicator.
  public var mcpURL: URL { URL(string: "/api/mcp", relativeTo: baseURL)!.absoluteURL }

  /// The OAuth resource indicator of the REST API.
  public var apiURL: URL { URL(string: "/api", relativeTo: baseURL)!.absoluteURL }

  /// The OAuth resource indicator of one API.
  public func resource(_ api: JuniorAPI) -> URL { api == .rest ? apiURL : mcpURL }

  /// A dashboard page, for what the app opens on the web.
  public func page(_ path: String) -> URL? { URL(string: path, relativeTo: baseURL)?.absoluteURL }
}
