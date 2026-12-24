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

/// The squash-merge subject of a commit that changes `apps/ios`, such as
/// `feat(ios): Rename a thread (#4044)`. Squash-merge subjects are PR
/// titles, which Craft also reads. The scope does not matter.
struct IOSCommit: Equatable {
  /// Craft's changelog category, such as `New Features ✨`.
  let category: String
  /// The subject after `type(scope): `, or all of it without that prefix.
  let title: String

  init(subject: String) {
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

/// The "What to Test" notes: `releases` as the app's changelog shows them,
/// in plain text. A beta's notes end with `Commit <commit>`, so a promotion
/// knows where the build stopped; External Testers' notes have no commit.
/// `since` names where an empty list starts. Entries that do not fit
/// TestFlight's limit become one "And N more." line.
func testerNotes(releases: [ChangelogRelease], since: String, commit: String?) -> String {
  let entries = releases.flatMap { release in
    release.groups.flatMap { group in group.entries.map { (release.version, plainText(group.title), plainText($0)) } }
  }
  let commitLine = commit.map { "\n\nCommit \($0)" } ?? ""
  guard !entries.isEmpty else { return "No iOS changes since \(since)." + commitLine }
  func notes(keeping count: Int) -> String {
    var text = ""
    var version: String?
    var title: String?
    for (entryVersion, entryTitle, entry) in entries.prefix(count) {
      if entryVersion != version {
        text += (text.isEmpty ? "" : "\n\n") + entryVersion
        version = entryVersion
        title = nil
      }
      if entryTitle != title {
        text += "\n\n\(entryTitle)"
        title = entryTitle
      }
      text += "\n- \(entry)"
    }
    let more = entries.count - count
    return text + (more > 0 ? "\n\nAnd \(more) more." : "") + commitLine
  }
  var count = entries.count
  while count > 0, notes(keeping: count).utf16.count > whatToTestLimit { count -= 1 }
  return notes(keeping: count)
}

/// The notes for a tester who updates from a build of version `previous` to
/// one of `release` that bundles `markdown`. An empty `previous` lists the
/// Upcoming section only.
func updateNotes(_ markdown: String, from previous: String, to release: String, commit: String?) -> String {
  let since = previous.isEmpty ? release : previous
  let releases = ChangelogParser.whatsNew(in: ChangelogParser.parse(from: markdown), since: since, upTo: release)
  return testerNotes(releases: releases, since: since, commit: commit)
}

/// Changelog text without Markdown links or emoji: `Rename (#4044)` for
/// `Rename ([#4044](…))`, and `Bug Fixes` for `Bug Fixes 🐛`. TestFlight
/// shows plain text and rejects "What to Test" notes with emoji.
private func plainText(_ text: String) -> String {
  var scalars = String.UnicodeScalarView()
  for scalar in text.replacing(#/\[([^\]]+)\]\([^)]*\)/#, with: { String($0.1) }).unicodeScalars {
    let properties = scalar.properties
    let emoji = properties.isEmojiPresentation || (properties.isEmoji && scalar.value > 0x238C)
    if !emoji && scalar != "\u{FE0F}" && scalar != "\u{200D}" { scalars.append(scalar) }
  }
  return String(scalars).trimmingCharacters(in: .whitespaces)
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
