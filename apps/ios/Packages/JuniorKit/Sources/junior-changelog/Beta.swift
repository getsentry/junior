import ChangelogFormat
import Foundation

/// TestFlight's limit for a build's "What to Test" text.
let whatToTestLimit = 4000

/// The latest server release among `tags`: the highest `X.Y.Z` tag. The app
/// and the server share this version.
func latestRelease(tags: [String]) -> String? {
  tags.compactMap { tag in SemanticVersion(tag).map { (tag, $0) } }.max { $0.1 < $1.1 }?.0
}

/// The commit of the build whose notes are `notes`: their last line,
/// `Commit abc1234`.
func betaCommit(notes: String) -> String? {
  guard let last = notes.split(whereSeparator: \.isNewline).last?.trimmingCharacters(in: .whitespaces),
    last.hasPrefix("Commit ")
  else { return nil }
  let commit = last.dropFirst("Commit ".count)
  return commit.count >= 7 && commit.allSatisfy(\.isHexDigit) ? String(commit) : nil
}

/// Where the notes of a build promoted to the external group start, and the
/// name that "No iOS changes since" uses for it: the commit in the external
/// build's notes, else the release tag of the external build's version, else
/// `fallback`. Pass only a commit and a tag that git knows.
func promotionStart(
  externalCommit: String?, externalRelease: String?, fallback: @autoclosure () throws -> String
) rethrows -> (start: String, since: String) {
  if let externalCommit { return (externalCommit, "the last external build") }
  let start = try externalRelease ?? fallback()
  return (start, start)
}

/// The squash-merge subject of a commit that changes `apps/ios`, such as
/// `feat(ios): Rename a conversation (#4044)`. Squash-merge subjects are PR
/// titles, which Craft also reads. The scope does not matter.
struct IOSCommit: Equatable {
  let subject: String
  /// Craft's changelog category, such as `New Features ✨`.
  let category: String
  /// The subject after `type(scope): `, or all of it without that prefix.
  let title: String

  init(subject: String) {
    self.subject = subject
    let pattern = #/^(?<type>\w+)(\([^)]*\))?(?<breaking>!?): (?<title>.+)$/#
    guard let match = subject.wholeMatch(of: pattern) else {
      title = subject
      category = "Internal Changes 🔧"
      return
    }
    self.title = String(match.title)
    self.category =
      if !match.breaking.isEmpty { "Breaking Changes 🛠" } else {
        switch match.type {
        case "feat": "New Features ✨"
        case "fix": "Bug Fixes 🐛"
        case "docs": "Documentation 📚"
        default: "Internal Changes 🔧"
        }
      }
  }
}

/// The "What to Test" notes: one subject a line, as `git log` orders them,
/// then `Commit <commit>`, so a promotion knows where this build stopped.
/// `since` names where the list starts. Subjects that do not fit
/// TestFlight's limit become one "And N more." line.
func betaNotes(commits: [IOSCommit], since: String, commit: String) -> String {
  let lines = commits.isEmpty ? ["No iOS changes since \(since)."] : commits.map(\.subject)
  func notes(keeping count: Int) -> String {
    let more = lines.count - count
    return (lines.prefix(count) + (more > 0 ? ["And \(more) more."] : [])).joined(separator: "\n")
      + "\n\nCommit \(commit)"
  }
  var count = lines.count
  while count > 0, notes(keeping: count).utf16.count > whatToTestLimit { count -= 1 }
  return notes(keeping: count)
}

/// `markdown` with an `## Upcoming` section on top in Craft's format, so the
/// app shows this beta's entries. Unchanged without entries.
func changelog(_ markdown: String, upcoming commits: [IOSCommit]) -> String {
  guard !commits.isEmpty else { return markdown }
  var categories: [String] = []
  for commit in commits where !categories.contains(commit.category) { categories.append(commit.category) }
  var section = "## \(upcomingRelease)\n"
  for category in categories {
    section += "\n### \(category)\n\n"
    for commit in commits where commit.category == category { section += "- (ios) \(linked(commit.title))\n" }
  }
  guard let first = markdown.range(of: "\n## ") else { return markdown + "\n" + section }
  let release = markdown.index(after: first.lowerBound)
  return String(markdown[..<release]) + section + "\n" + markdown[release...]
}

/// The pull request numbers in `subjects`, from their `(#4044)` ends.
func pullRequestNumbers(subjects: [String]) -> Set<Int> {
  Set(subjects.compactMap { subject in subject.firstMatch(of: #/ \(#(\d+)\)$/#).flatMap { Int($0.1) } })
}

/// `markdown` with only the released entries of `pullRequests`, each scoped
/// `(ios)` in place of Craft's scope. The app then lists the pull requests
/// that changed `apps/ios`, as the TestFlight notes do, whatever their scope.
func keepingIOSEntries(_ markdown: String, pullRequests: Set<Int>) -> String {
  markdown.split(separator: "\n", omittingEmptySubsequences: false).compactMap { line in
    guard line.hasPrefix("- ") else { return String(line) }
    guard let number = line.firstMatch(of: #/ in \[#(\d+)\]\(/#).flatMap({ Int($0.1) }),
      pullRequests.contains(number)
    else { return nil }
    return "- (ios) " + line.dropFirst(2).replacing(#/^\([^)]*\) /#, with: "")
  }.joined(separator: "\n")
}

/// The title with its `(#4044)` as a pull request link, as Craft writes it.
private func linked(_ title: String) -> String {
  title.replacing(#/ \(#(\d+)\)$/#) { " ([#\($0.1)](https://github.com/getsentry/junior/pull/\($0.1)))" }
}
