import Foundation

/// The Junior this app talks to, through its REST API at `/api`.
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

  /// The OAuth resource indicator of the REST API.
  public var apiURL: URL { URL(string: "/api", relativeTo: baseURL)!.absoluteURL }

  /// A dashboard page, for what the app opens on the web.
  public func page(_ path: String) -> URL? { URL(string: path, relativeTo: baseURL)?.absoluteURL }

  /// The dashboard path and query of `url`, a link to this server's dashboard,
  /// or nil for a link to another site.
  public func dashboardPath(of url: URL) -> String? {
    guard url.scheme == baseURL.scheme, url.host() == baseURL.host(), url.port == baseURL.port,
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return nil }
    let path = components.percentEncodedPath
    return components.percentEncodedQuery.map { "\(path)?\($0)" } ?? path
  }
}
