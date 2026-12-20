import ChangelogFormat
import JuniorKit
import SwiftUI

/// The iOS releases of the bundled root `CHANGELOG.md`, newest first, and
/// whether some are newer than the version that the person last saw.
public enum BundledChangelog {
  public static var releases: [ChangelogRelease] {
    let markdown = Bundle.main.url(forResource: "CHANGELOG", withExtension: "md")
      .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    return ChangelogParser.parse(from: markdown ?? "")
  }

  /// True on a fresh install, and after an update that added releases, until
  /// the person opens the changelog.
  static func hasUnseen(_ defaults: UserDefaults = .standard) -> Bool {
    let version = AppBuild.current.changelogVersion
    guard let last = defaults.string(forKey: "lastSeenVersion") else { return !releases.isEmpty }
    let unseen = ChangelogParser.whatsNew(in: releases, lastSeenVersion: last, currentVersion: version)
    return !unseen.isEmpty
  }

  /// Records that the person saw the changelog of this version.
  public static func markSeen(_ defaults: UserDefaults = .standard) {
    defaults.set(AppBuild.current.changelogVersion, forKey: "lastSeenVersion")
  }
}
