import JuniorKit
import SwiftUI

/// The launch arguments (`LaunchArgument`) as they were at launch.
public struct LaunchOptions {
  public var server: URL?
  var fixedNow: Date?
  public var open: String?
  public var theme: ThemeChoice?
  var accessToken: String?
  public var signOut = false

  public static var current: LaunchOptions {
    LaunchOptions(
      server: LaunchArgument.server.urlValue,
      fixedNow: LaunchArgument.fixedNow.stringValue.flatMap(Date.junior),
      open: LaunchArgument.open.stringValue,
      theme: LaunchArgument.theme.stringValue.flatMap(ThemeChoice.init(rawValue:)),
      accessToken: LaunchArgument.accessToken.stringValue,
      signOut: LaunchArgument.signOut.boolValue)
  }
}
