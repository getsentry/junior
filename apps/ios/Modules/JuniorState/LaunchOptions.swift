import JuniorKit
import SwiftUI

/// The launch settings (`LaunchEnvironment`, `LaunchArgument`) as they were
/// at launch.
public struct LaunchOptions {
  public var server: URL?
  var fixedNow: Date?
  public var open: String?
  public var theme: ThemeChoice?
  var accessToken: AccessToken?
  public var signOut = false

  public static var current: LaunchOptions {
    LaunchOptions(
      server: LaunchEnvironment.server.urlValue,
      fixedNow: LaunchEnvironment.fixedNow.value.flatMap(Date.junior),
      open: LaunchEnvironment.open.value,
      theme: LaunchEnvironment.theme.value.flatMap(ThemeChoice.init(rawValue:)),
      accessToken: LaunchEnvironment.accessToken.value.map(AccessToken.init(rawValue:)),
      signOut: LaunchArgument.signOut.isOn)
  }
}
