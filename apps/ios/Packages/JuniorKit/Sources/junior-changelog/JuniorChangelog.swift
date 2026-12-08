import Foundation

/// The TestFlight lanes' changelog steps (`fastlane/Fastfile`), run in a git
/// checkout with its history and tags:
///
///     swift run junior-changelog beta <CHANGELOG.md> <result.json>
///     swift run junior-changelog promote <external-notes.txt> <external-version> <build-notes.txt> <notes.txt>
///
/// An iOS entry is a commit that changes `apps/ios`, whatever its scope.
///
/// `beta` lists the iOS entries since the latest release tag. It keeps only
/// the released iOS entries in CHANGELOG.md, adds the new ones as an
/// Upcoming section, and writes
/// `{"version", "channel", "commit", "notes"}` to `result.json`.
///
/// `promote` writes the notes for a build that goes to the external group:
/// the iOS entries from the commit in the group's newest build's notes to the
/// commit in this build's notes. Without the group's commit, they start at the
/// release tag of that build's version, which was the latest release tag when
/// it was built. Without that tag (`<external-version>` is empty when the
/// group has no other build), they start at the latest release tag before
/// this build.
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
    case ("beta", 3): try beta(changelogPath: arguments[1], resultPath: arguments[2])
    case ("promote", 5):
      try promote(
        externalNotesPath: arguments[1], externalVersion: arguments[2], buildNotesPath: arguments[3],
        notesPath: arguments[4])
    default:
      let usage = """
        usage: junior-changelog beta <CHANGELOG.md> <result.json>
               junior-changelog promote <external-notes.txt> <external-version> <build-notes.txt> <notes.txt>

        """
      FileHandle.standardError.write(Data(usage.utf8))
      exit(2)
    }
  }

  static func beta(changelogPath: String, resultPath: String) throws {
    let release = try releaseTag(at: "HEAD")
    let head = try git("rev-parse", "--short", "HEAD")
    let channel = try git("rev-parse", "HEAD") == git("rev-parse", "\(release)^{commit}") ? "rc" : "beta"
    let commits = try iosCommits(from: release, to: "HEAD")
    let pullRequests = pullRequestNumbers(subjects: try iosSubjects("HEAD"))

    let changelogURL = URL(fileURLWithPath: changelogPath)
    let released = try keepingIOSEntries(String(contentsOf: changelogURL, encoding: .utf8), pullRequests: pullRequests)
    try changelog(released, upcoming: commits).write(to: changelogURL, atomically: true, encoding: .utf8)
    let notes = betaNotes(commits: commits, since: release, commit: head)
    try JSONEncoder().encode(Result(version: release, channel: channel, commit: head, notes: notes))
      .write(to: URL(fileURLWithPath: resultPath))
  }

  static func promote(externalNotesPath: String, externalVersion: String, buildNotesPath: String, notesPath: String)
    throws
  {
    guard let build = betaCommit(notes: try String(contentsOfFile: buildNotesPath, encoding: .utf8)) else {
      fail("The build's notes do not end with a `Commit <sha>` line.")
    }
    guard known(build) else { fail("git does not know the build's commit \(build). Fetch it first.") }
    // A build of a deleted branch has a commit that git does not know.
    let external = betaCommit(notes: try String(contentsOfFile: externalNotesPath, encoding: .utf8))
      .flatMap { known($0) ? $0 : nil }
    let externalRelease = externalVersion.isEmpty || !known("refs/tags/\(externalVersion)") ? nil : externalVersion
    let (start, since) = try promotionStart(
      externalCommit: external, externalRelease: externalRelease, fallback: releaseTag(at: build))
    let notes = betaNotes(commits: try iosCommits(from: start, to: build), since: since, commit: build)
    try notes.write(toFile: notesPath, atomically: true, encoding: .utf8)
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
