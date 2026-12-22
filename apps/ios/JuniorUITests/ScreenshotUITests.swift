import UIKit
import XCTest

/// Saves screenshots for `sim.sh shots`. `launch()` returns only once the app
/// has launched, so no shot catches the launch screen, as a fixed wait after
/// `simctl launch` did. Without the shots it skips.
@MainActor
final class ScreenshotUITests: XCTestCase {
  func testShots() throws {
    guard let dir = UITestEnvironment.shotsDir.value, let shots = UITestEnvironment.shots.value else {
      throw XCTSkip("Run through scripts/screenshots.sh")
    }
    let server = UITestEnvironment.server.value ?? "http://127.0.0.1:4317"
    if let pose = UITestEnvironment.hinge.value { try setHinge(pose) }
    XCUIDevice.shared.orientation = UITestEnvironment.orientation.value == "landscape" ? .landscapeLeft : .portrait
    // A cold first launch shows the list still loading after the shot delay.
    let warmUp = launch(server: server, path: "/", theme: "dark")
    let row = warmUp.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Investigate checkout latency"))
    XCTAssertTrue(row.firstMatch.waitForExistence(timeout: 30))
    // iOS asks once, and its alert would cover the shots.
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
    if allow.waitForExistence(timeout: 10) { allow.tap() }
    warmUp.terminate()
    // A shot is `name|dashboard path|theme|swipes up`, separated by `;`.
    for shot in shots.split(separator: ";") {
      let parts = shot.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
      let app = launch(server: server, path: parts[1], theme: parts.count > 2 ? parts[2] : "dark")
      sleep(3)
      if parts.count > 3, let swipes = Int(parts[3]) {
        // Left of the center, which is outside Settings on a half-open iPhone Duo.
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.35))
        for _ in 0..<swipes {
          start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        sleep(1)
      }
      let file = URL(fileURLWithPath: dir).appending(path: "\(parts[0]).png")
      try png(XCUIScreen.main.screenshot().image).write(to: file)
      app.terminate()
    }
  }

  private func launch(server: String, path: String, theme: String) -> XCUIApplication {
    let app = XCUIApplication.junior()
    app.launchEnvironment = [
      LaunchEnvironment.server.rawValue: server, LaunchEnvironment.fixedNow.rawValue: "2026-08-07T12:00:00Z",
      LaunchEnvironment.open.rawValue: path, LaunchEnvironment.theme.rawValue: theme,
      LaunchEnvironment.accessToken.rawValue: "mock-access-token",
    ]
    app.launch()
    return app
  }

  /// Opens the hinge of iPhone Duo to a pose. It turns the angle before the
  /// orientation, because a new angle can move the app to the other display.
  private func setHinge(_ pose: String) throws {
    let angles: [String: CGFloat] = ["closed": 0, "book": .pi * 110 / 180, "open": .pi]
    let angle = try XCTUnwrap(angles[pose], "No hinge pose \(pose)")
    let hinge = try XCTUnwrap(XCUIDevice.shared.hinge, "The device has no hinge")
    hinge.angle = angle
  }

  /// Redraw so the file is upright whatever orientation the capture has.
  private func png(_ image: UIImage) -> Data {
    let format = UIGraphicsImageRendererFormat()
    format.scale = image.scale
    return UIGraphicsImageRenderer(size: image.size, format: format).pngData { _ in image.draw(at: .zero) }
  }
}
