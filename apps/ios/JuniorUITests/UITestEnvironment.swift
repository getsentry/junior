import Foundation

/// The environment variables the UI tests read. `scripts/sim.sh` sets each one
/// as `TEST_RUNNER_<name>`, and the JuniorUITests scheme lists them
/// (`project.yml`).
enum UITestEnvironment: String, CaseIterable {
  /// The mock MCP server (`scripts/mock-server.mjs`).
  case server = "JUNIOR_IOS_SERVER"
  /// The folder that `ScreenshotUITests` saves shots to.
  case shotsDir = "JUNIOR_IOS_SHOTS_DIR"
  /// The shots to take, as `name|dashboard path|theme`, separated by `;`.
  case shots = "JUNIOR_IOS_SHOTS"
  /// `portrait` or `landscape`.
  case orientation = "JUNIOR_IOS_ORIENTATION"
  /// The pose of the iPhone Duo hinge: `closed`, `book`, or `open`.
  case hinge = "JUNIOR_IOS_HINGE"

  var value: String? { ProcessInfo.processInfo.environment[rawValue] }
}
