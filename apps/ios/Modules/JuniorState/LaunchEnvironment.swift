import Foundation

/// The environment variables the app reads at launch. The Junior scheme lists
/// each one, turned off (`project.yml`), and the UI tests set them. A variable
/// wins over a value saved in `UserDefaults`, so the debug menu saves values
/// that last until it clears them. The UI tests compile this
/// file too, so it imports only Foundation.
public enum LaunchEnvironment: String, CaseIterable, Sendable {
  /// The MCP server to use for this launch, such as the mock server.
  case server = "JUNIOR_SERVER"
  /// The server the app remembers after a sign-in. The app writes it.
  case rememberedServer = "JUNIOR_REMEMBERED_SERVER"
  /// A fixed time for the clock (ISO 8601), so relative times do not change.
  case fixedNow = "JUNIOR_FIXED_NOW"
  /// A dashboard path to open at launch, such as `/inbox`.
  case open = "JUNIOR_OPEN"
  /// `dark` or `light`, in place of the saved theme.
  case theme = "JUNIOR_THEME"
  /// Debug builds: start signed in with this access token.
  case accessToken = "JUNIOR_ACCESS_TOKEN"
  /// A Sentry DSN in place of the build's, so a local run sends events and
  /// shows the Reply rating thumbs.
  case sentryDSN = "SENTRY_DSN"

  /// The `UserDefaults` key of the saved value. The remembered server keeps
  /// the key that earlier versions saved it under, so an upgrade keeps it.
  private var savedKey: String { self == .rememberedServer ? "serverURL" : rawValue }

  /// The variable, or else the saved value. Setting `nil` clears the saved
  /// value.
  public var value: String? {
    get { ProcessInfo.processInfo.environment[rawValue] ?? UserDefaults.standard.string(forKey: savedKey) }
    nonmutating set { UserDefaults.standard.set(newValue, forKey: savedKey) }
  }

  public var urlValue: URL? { value.flatMap(URL.init(string:)) }
}
