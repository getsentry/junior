import ChangelogFormat
import Foundation

/// The TestFlight lanes' changelog steps (`fastlane/Fastfile`), run in a git
/// checkout with its history and tags:
///
///     swift run junior-changelog beta <previous-version> <CHANGELOG.md> <result.json>
///     swift run junior-changelog promote <external-version> <build-notes.txt> <notes.txt>
///
/// An iOS entry is a commit that changes `apps/ios`, whatever its scope.
///
/// `beta` lists the iOS entries since the latest release tag. It keeps only
/// the released iOS entries in CHANGELOG.md, adds the new ones as an
/// Upcoming section, and writes
/// `{"version", "channel", "commit", "notes"}` to `result.json`. The notes
/// are what the app's What's New shows a tester who updates from
/// `<previous-version>`, the version of the newest TestFlight build. A build
/// of a release tag has no Upcoming section: its entries are in the release's
/// own section. Without a previous version, they list the Upcoming section only.
///
/// `promote` writes the notes for a build that goes to the external group:
/// what the app's What's New shows a tester who updates from
/// `<external-version>`, the version of the group's newest other build. It
/// reads the changelog that the build bundles, so the notes list the same
/// versions, categories, and entries, without a `Commit` line. Without an
/// external version (the group has no other build), they list the Upcoming
/// section only. A build whose notes have no `Commit` line keeps its notes.
@main
struct JuniorChangelog {
  struct Result: Encodable {
    var version: String
    var channel: String
    var commit: String
    var notes: String
  }

  static func main() throws {
    let arguments = Array(CommandLine.arguments.dropFirst())
    switch (arguments.first, arguments.count) {
    case ("beta", 4):
      try beta(previousVersion: arguments[1], changelogPath: arguments[2], resultPath: arguments[3])
    case ("promote", 4):
      try promote(externalVersion: arguments[1], buildNotesPath: arguments[2], notesPath: arguments[3])
    default:
      let usage = """
        usage: junior-changelog beta <previous-version> <CHANGELOG.md> <result.json>
               junior-changelog promote <external-version> <build-notes.txt> <notes.txt>

        """
      FileHandle.standardError.write(Data(usage.utf8))
      exit(2)
    }
  }

  static func beta(previousVersion: String, changelogPath: String, resultPath: String) throws {
    let release = try releaseTag(at: "HEAD")
    let head = try git("rev-parse", "--short", "HEAD")
    let channel = try git("rev-parse", "HEAD") == git("rev-parse", "\(release)^{commit}") ? "rc" : "beta"
    let changelogURL = URL(fileURLWithPath: changelogPath)
    let bundled = try bundledChangelog(String(contentsOf: changelogURL, encoding: .utf8), release: release, at: "HEAD")
    try bundled.write(to: changelogURL, atomically: true, encoding: .utf8)
    let notes = updateNotes(bundled, from: previousVersion, to: release, commit: head)
    try JSONEncoder().encode(Result(version: release, channel: channel, commit: head, notes: notes))
      .write(to: URL(fileURLWithPath: resultPath))
  }

  static func promote(externalVersion: String, buildNotesPath: String, notesPath: String) throws {
    let buildNotes = try String(contentsOfFile: buildNotesPath, encoding: .utf8)
    guard let build = betaCommit(notes: buildNotes) else {
      // Notes without a commit were written for External Testers already,
      // by an earlier promotion that stopped after it set them, or by hand.
      FileHandle.standardError.write(Data("The build's notes have no `Commit <sha>` line. Keeping them.\n".utf8))
      return try buildNotes.write(toFile: notesPath, atomically: true, encoding: .utf8)
    }
    guard known(build) else { fail("git does not know the build's commit \(build). Fetch it first.") }
    let release = try releaseTag(at: build)
    let bundled = try bundledChangelog(git("show", "\(build):CHANGELOG.md"), release: release, at: build)
    try updateNotes(bundled, from: externalVersion, to: release, commit: nil)
      .write(toFile: notesPath, atomically: true, encoding: .utf8)
  }

  /// Craft's `markdown` as a beta of `commit` bundles it: the released
  /// entries of iOS pull requests, and the iOS entries since `release` as an
  /// Upcoming section.
  static func bundledChangelog(_ markdown: String, release: String, at commit: String) throws -> String {
    let pullRequests = pullRequestNumbers(subjects: try iosSubjects(commit))
    return changelog(
      keepingIOSEntries(markdown, pullRequests: pullRequests), upcoming: try iosCommits(from: release, to: commit))
  }

  /// The latest release tag that `commit` contains.
  static func releaseTag(at commit: String) throws -> String {
    let tags = try git("tag", "--merged", commit).split(separator: "\n").map(String.init)
    guard let release = latestRelease(tags: tags) else {
      fail("\(commit) has no X.Y.Z release tag. Check out the history with its tags.")
    }
    return release
  }

  /// The commits in `start..end` that change `apps/ios`, newest first.
  static func iosCommits(from start: String, to end: String) throws -> [IOSCommit] {
    try iosSubjects("\(start)..\(end)").map(IOSCommit.init(subject:))
  }

  /// The subjects of the commits in `revisions` that change `apps/ios`.
  static func iosSubjects(_ revisions: String) throws -> [String] {
    // `:(top)` makes the path relative to the repository root, not to the
    // directory that fastlane runs in.
    try git("log", "--format=%s", revisions, "--", ":(top)apps/ios").split(separator: "\n").map(String.init)
  }

  static func known(_ commit: String) -> Bool { (try? git("cat-file", "-e", "\(commit)^{commit}")) != nil }

  /// Run git and return its output, trimmed. Throws when git fails.
  static func git(_ arguments: String...) throws -> String {
    let process = Process()
    let output = Pipe()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    process.arguments = ["git"] + arguments
    process.standardOutput = output
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else {
      throw GitError(arguments: arguments, status: process.terminationStatus)
    }
    return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  static func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("junior-changelog: \(message)\n".utf8))
    exit(1)
  }
}
