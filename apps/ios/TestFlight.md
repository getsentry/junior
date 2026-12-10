# TestFlight

## Betas

Each server release runs `.github/workflows/ios-beta.yml` on the release
tag. Prereleases do not. It uploads a signed build to TestFlight for the
internal group. To make a beta of a branch, add the `trigger-ios-beta` label
to its pull request, or run the workflow from the Actions tab.

- **Version:** the latest server release tag, such as `0.333.0`. TestFlight
  sets the build number. Betas keep the same version until the next server
  release.
- **What to Test:** the beta's `Upcoming` section as the in-app changelog
  shows it, in plain text without emoji, then a `Commit <sha>` line.
  TestFlight rejects emoji in these notes. A promotion reads that line.
- **In-app changelog:** the beta adds the same commits as an `Upcoming`
  section to the root `CHANGELOG.md` that the app bundles. Craft writes the
  released sections at each server release, from the pull request titles.
  The beta keeps only the released entries of iOS commits and scopes them
  `(ios)`, which the app reads. The app shows every category, so it lists
  the same commits as the notes.

An iOS commit is a commit that changes `apps/ios`, whatever the scope of its
subject. A `ref(conversations)` pull request that changes the app shows, and
a `ci(ios)` pull request that changes only a workflow does not.

## Promote to External Testers

In `apps/ios`, `make promote BUILD=59` runs
`.github/workflows/ios-promote.yml` with `gh`. Add `DRY_RUN=1` to only print
the notes in the run log. The workflow:

1. Finds the build and the newest other build in External Testers.
2. Sets the build's "What to Test" to what the app's What's New shows a
   tester who updates from the other build: the `Upcoming` section, then
   each release after the other build's version, by category. It reads the
   changelog that the build bundles, so the text matches the app. The notes
   have no `Commit` line. Without an earlier external build, it lists the
   `Upcoming` section only. If the build's notes have no `Commit` line, for
   example after a promotion that stopped after it set them, it keeps them.
3. Gives the build to External Testers, which submits it for Beta App
   Review. The first build of each version gets a full review.

A build has one "What to Test" text, which every group sees.

The workflow runs on Linux. `junior-changelog` (`Packages/JuniorKit`)
depends only on `ChangelogFormat`, which uses only Foundation. Keep it that
way.
