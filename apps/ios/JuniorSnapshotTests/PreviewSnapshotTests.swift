import SnapshottingTests

/// Spike: one snapshot per `#Preview` in the app, on whatever simulator runs
/// the test.
final class PreviewSnapshotTests: SnapshotTest {
  override class func snapshotPreviewModules() -> [String]? { ["Junior"] }
}
