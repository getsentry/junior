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

  /// The MCP endpoint, which is also the OAuth resource indicator.
  public var mcpURL: URL { URL(string: "/api/mcp", relativeTo: baseURL)!.absoluteURL }

  /// A dashboard page, for what the app opens on the web.
  public func page(_ path: String) -> URL? { URL(string: path, relativeTo: baseURL)?.absoluteURL }
}
