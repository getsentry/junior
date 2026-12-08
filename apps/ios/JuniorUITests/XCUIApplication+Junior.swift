import XCTest

extension XCUIApplication {
  /// The app with animations off, so a test acts on UI that has stopped
  /// moving. A test that needs animations removes
  /// `LaunchArgument.disableAnimations.flag` from `launchArguments`.
  static func junior() -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = [LaunchArgument.disableAnimations.flag]
    return app
  }
}
