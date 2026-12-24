import ChangelogFormat
import Testing

@testable import junior_changelog

@Suite struct BetaTests {
  private let rename = IOSCommit(subject: "feat(ios): Rename a conversation (#4044)")
  private let fix = IOSCommit(subject: "fix(ios,dashboard): Keep the drawer open (#4050)")

  @Test func picksTheHighestReleaseTag() {
    #expect(latestRelease(tags: ["0.99.0", "0.313.0", "0.312.1", "v2.0.0", "1.0.0-rc.1", "ios/1.0.0"]) == "0.313.0")
    #expect(latestRelease(tags: ["nightly"]) == nil)
  }

  @Test func readsTheCommitOnTheLastLineOfTheNotes() {
    #expect(betaCommit(notes: "feat(ios): A (#1)\n\nCommit abc1234\n") == "abc1234")
    #expect(betaCommit(notes: "Commit abc1234\nfeat(ios): A (#1)") == nil)
    #expect(betaCommit(notes: "Commit main") == nil)
    #expect(betaCommit(notes: "") == nil)
  }

  @Test func sortsSubjectsOfAnyScopeIntoCraftCategories() {
    #expect(rename.title == "Rename a conversation (#4044)")
    #expect(rename.category == "New Features ✨")
    #expect(fix.category == "Bug Fixes 🐛")
    #expect(IOSCommit(subject: "feat(ios)!: Drop iOS 17 (#4060)").category == "Breaking Changes 🛠")
    #expect(IOSCommit(subject: "ref(ios): Split the shell (#4061)").category == "Internal Changes 🔧")
    let conversations = IOSCommit(subject: "fix(conversations): Keep the title (#4062)")
    #expect(conversations.title == "Keep the title (#4062)")
    #expect(conversations.category == "Bug Fixes 🐛")
    #expect(IOSCommit(subject: "feat: Add a thing (#4063)").title == "Add a thing (#4063)")
    let merge = IOSCommit(subject: "Merge main into ios-changelog")
    #expect(merge.title == "Merge main into ios-changelog")
    #expect(merge.category == "Internal Changes 🔧")
  }

  @Test func notesListWhatTheAppShowsAfterAnUpdate() {
    let markdown = """
      # Changelog

      ## 0.314.0

      ### Bug Fixes 🐛

      - (ios) Keep the title by @a in [#4062](https://x/4062)

      ## 0.313.0

      ### New Features ✨

      - (ios) Old by @a in [#4000](https://x/4000)
      """
    let beta = changelog(markdown, upcoming: [rename, fix])
    #expect(
      updateNotes(beta, from: "0.313.0", to: "0.314.0", commit: nil) == """
        Upcoming

        New Features
        - Rename a conversation (#4044)

        Bug Fixes
        - Keep the drawer open (#4050)

        0.314.0

        Bug Fixes
        - Keep the title (#4062)
        """)
    let releaseBuild = updateNotes(markdown, from: "0.313.0", to: "0.314.0", commit: "abc1234")
    #expect(releaseBuild == "0.314.0\n\nBug Fixes\n- Keep the title (#4062)\n\nCommit abc1234")
    let firstBuild = updateNotes(beta, from: "", to: "0.314.0", commit: nil)
    #expect(firstBuild.hasPrefix("Upcoming\n") && !firstBuild.contains("0.314.0"))
    let rebuild = updateNotes(markdown, from: "0.314.0", to: "0.314.0", commit: "abc1234")
    #expect(rebuild == "No iOS changes since 0.314.0.\n\nCommit abc1234")
  }

  @Test func notesStayUnderTheTestFlightLimit() {
    let upcoming = changelog("# Changelog\n", upcoming: Array(repeating: rename, count: 200))
    let releases = ChangelogParser.parse(from: upcoming)
    let notes = testerNotes(releases: releases, since: "0.313.0", commit: "abc1234")
    #expect(notes.utf16.count <= whatToTestLimit)
    #expect(notes.hasPrefix("Upcoming\n\nNew Features\n- Rename a conversation (#4044)\n"))
    #expect(notes.hasSuffix("more.\n\nCommit abc1234"))
    #expect(betaCommit(notes: notes) == "abc1234")
  }

  @Test func keepsOnlyReleasedEntriesOfIOSPullRequests() {
    let subjects = ["feat(ios): Rename a conversation (#4044)", "Merge main", "ref(core): B (#12) (#13)"]
    #expect(pullRequestNumbers(subjects: subjects) == [4044, 13])
    let markdown = """
      ## 0.313.0

      ### Bug Fixes 🐛

      #### Conversations

      - Keep the title by @a in [#4062](https://x/4062)

      #### Other

      - (conversations) Keep the drawer by @a in [#4063](https://x/4063)
      - (core) Not iOS by @a in [#4064](https://x/4064)
      - (ios) Only a workflow by @a in [#4065](https://x/4065)
      """
    let marked = keepingIOSEntries(markdown, pullRequests: [4062, 4063])
    #expect(marked.contains("- (ios) Keep the title by @a in [#4062](https://x/4062)"))
    #expect(marked.contains("- (ios) Keep the drawer by @a in [#4063](https://x/4063)"))
    #expect(!marked.contains("#4064"))
    #expect(!marked.contains("#4065"))
    let entries = ChangelogParser.parse(from: marked).flatMap(\.groups).flatMap(\.entries)
    #expect(entries == ["Keep the title ([#4062](https://x/4062))", "Keep the drawer ([#4063](https://x/4063))"])
  }

  @Test func addsAnUpcomingSectionThatTheAppReads() {
    let markdown = "# Changelog\n\n## 0.313.0\n\n### New Features ✨\n\n- (ios) Old by @a in [#1](https://x/1)\n"
    let updated = changelog(markdown, upcoming: [rename, fix])
    #expect(updated.hasPrefix("# Changelog\n\n## Upcoming\n\n### New Features ✨\n\n- (ios) Rename a conversation"))
    let releases = ChangelogParser.parse(from: updated)
    #expect(releases.map(\.version) == ["Upcoming", "0.313.0"])
    #expect(
      releases[0].groups == [
        ChangelogGroup(
          title: "New Features ✨",
          entries: ["Rename a conversation ([#4044](https://github.com/getsentry/junior/pull/4044))"]),
        ChangelogGroup(
          title: "Bug Fixes 🐛",
          entries: ["Keep the drawer open ([#4050](https://github.com/getsentry/junior/pull/4050))"]),
      ])
    #expect(changelog(markdown, upcoming: []) == markdown)
  }
}
