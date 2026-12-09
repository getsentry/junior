import XCTest

extension XCUIApplication {
  /// The app with animations off, so a test acts on UI that has stopped
  /// moving, and without the first-launch onboarding. A test that needs
  /// either removes its flag from `launchArguments`.
  static func junior() -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = [LaunchArgument.disableAnimations.flag, LaunchArgument.skipOnboarding.flag]
    return app
  }
}
