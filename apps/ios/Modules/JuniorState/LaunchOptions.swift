import JuniorKit
import SwiftUI

/// Launch arguments for development and screenshots:
/// `-JuniorServer <url> -JuniorFixedNow <iso> -JuniorOpen <path> -JuniorTheme <dark|light>`,
/// and in debug builds `-JuniorAccessToken <token>` to start signed in,
/// `-JuniorSignOut YES` to start signed out, or `-JuniorSignInWithoutSheet YES`
/// to sign in without the browser sheet.
public struct LaunchOptions {
  public var server: URL?
  var fixedNow: Date?
  public var open: String?
  public var theme: ThemeChoice?
  var accessToken: String?
  public var signOut = false
  var signInWithoutSheet = false

  public static var current: LaunchOptions {
    let defaults = UserDefaults.standard
    return LaunchOptions(
      server: defaults.string(forKey: "JuniorServer").flatMap(URL.init(string:)),
      fixedNow: defaults.string(forKey: "JuniorFixedNow").flatMap(Date.junior),
      open: defaults.string(forKey: "JuniorOpen"),
      theme: defaults.string(forKey: "JuniorTheme").flatMap(ThemeChoice.init(rawValue:)),
      accessToken: defaults.string(forKey: "JuniorAccessToken"),
      signOut: defaults.bool(forKey: "JuniorSignOut"),
      signInWithoutSheet: defaults.bool(forKey: "JuniorSignInWithoutSheet"))
  }
}
