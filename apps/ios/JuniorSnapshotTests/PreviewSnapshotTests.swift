import SnapshottingTests

/// Renders each `#Preview` in the app and its modules to a PNG. Run it with
/// `scripts/sim.sh snapshots <out-dir>`. The linker drops a file of a static
/// module that nothing else uses, so put a preview in the file of its view.
final class PreviewSnapshotTests: SnapshotTest {
  override class func snapshotPreviews() -> [String]? { ["^Junior"] }
}
