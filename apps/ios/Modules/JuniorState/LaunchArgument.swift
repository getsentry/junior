import Foundation

/// The launch arguments the app reads, as `-<rawValue> <value>`. The Junior
/// scheme lists each one, turned off (`project.yml`), and the UI tests pass
/// them. A launch argument wins over a value saved in `UserDefaults`, so the
/// debug menu saves values that last until it clears them. The UI tests
/// compile this file too, so it imports only Foundation.
public enum LaunchArgument: String, CaseIterable, Sendable {
  /// The MCP server to use for this launch, such as the mock server.
  case server = "JuniorServer"
  /// The server the app remembers after a sign-in. The app writes it.
  case rememberedServer = "serverURL"
  /// A fixed time for the clock (ISO 8601), so relative times do not change.
  case fixedNow = "JuniorFixedNow"
  /// A dashboard path to open at launch, such as `/inbox`.
  case open = "JuniorOpen"
  /// `dark` or `light`, in place of the saved theme.
  case theme = "JuniorTheme"
  /// Debug builds: start signed in with this access token.
  case accessToken = "JuniorAccessToken"
  /// Debug builds: delete the saved sign-in at launch.
  case signOut = "JuniorSignOut"
  /// Debug builds: sign in without the browser sheet. Only the mock server
  /// approves without one.
  case signInWithoutSheet = "JuniorSignInWithoutSheet"

  /// The flag to put before the value in `launchArguments`.
  public var flag: String { "-\(rawValue)" }

  /// The launch argument, or else the saved value. Setting `nil` clears the
  /// saved value.
  public var stringValue: String? {
    get { UserDefaults.standard.string(forKey: rawValue) }
    nonmutating set { UserDefaults.standard.set(newValue, forKey: rawValue) }
  }

  /// `YES` or `true` as a launch argument, or a saved `true`.
  public var boolValue: Bool {
    get { UserDefaults.standard.bool(forKey: rawValue) }
    nonmutating set { UserDefaults.standard.set(newValue, forKey: rawValue) }
  }

  public var urlValue: URL? { stringValue.flatMap(URL.init(string:)) }
}
