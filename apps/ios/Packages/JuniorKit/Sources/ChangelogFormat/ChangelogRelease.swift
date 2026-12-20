import Foundation

/// The iOS entries of one `## version` section of the root `CHANGELOG.md`,
/// which Craft writes at each server release.
public struct ChangelogRelease: Equatable, Sendable {
  /// The header text, such as `0.313.0`.
  public let version: String
  public let groups: [ChangelogGroup]

  public init(version: String, groups: [ChangelogGroup]) {
    self.version = version
    self.groups = groups
  }
}
