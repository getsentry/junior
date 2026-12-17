import Foundation

/// A link into the app, such as from a widget: `io.sentry.junior://open`
/// and a dashboard path. The app opens the path as the web router does.
public enum AppLink {
  public static let scheme = "io.sentry.junior"
  private static let host = "open"

  /// The Inbox, or one item in it.
  public static func inbox(item: InboxItemID? = nil) -> URL {
    link("/inbox", query: item.map { [URLQueryItem(name: "item", value: $0.rawValue)] })
  }

  /// The Automations list, or one Automation.
  public static func automations(_ id: AutomationID? = nil) -> URL {
    link(id.map { "/automations/\($0.rawValue)" } ?? "/automations")
  }

  /// The dashboard path that a link carries, or nil for another URL.
  public static func dashboardPath(_ url: URL) -> String? {
    guard url.scheme == scheme, url.host() == host,
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return nil }
    let path = components.percentEncodedPath.isEmpty ? "/" : components.percentEncodedPath
    return components.percentEncodedQuery.map { "\(path)?\($0)" } ?? path
  }

  private static func link(_ path: String, query: [URLQueryItem]? = nil) -> URL {
    var components = URLComponents()
    components.scheme = scheme
    components.host = host
    components.path = path
    components.queryItems = query
    return components.url!
  }
}
