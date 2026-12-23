# TestFlight

## Betas

Each server release runs `.github/workflows/ios-beta.yml` on the release
tag. Prereleases do not. It uploads a signed build to TestFlight for the
internal group. To make a beta of a branch, add the `trigger-ios-beta` label
to its pull request, run `make beta` in `apps/ios`, or run the workflow from the
Actions tab.

- **Version:** the latest server release tag, such as `0.333.0`. TestFlight
  sets the build number. Betas keep the same version until the next server
  release.
- **What to Test:** what the app's What's New shows a tester who updates from
  the newest TestFlight build: the `Upcoming` section, then each release after
  that build's version. It is plain text without emoji, then a `Commit <sha>`
  line. A build of a release tag has no `Upcoming` section.
  TestFlight rejects emoji in these notes. `junior-changelog promote` reads
  that line.
- **In-app changelog:** the beta adds the same commits as an `Upcoming`
  section to the root `CHANGELOG.md` that the app bundles. Craft writes the
  released sections at each server release, from the pull request titles.
  The beta keeps only the released entries of iOS commits and scopes them
  `(ios)`, which the app reads. The app shows every category, so it lists
  the same commits as the notes.

An iOS commit is a commit that changes `apps/ios`, whatever the scope of its
subject. A `ref(threads)` pull request that changes the app shows, and
a `ci(ios)` pull request that changes only a workflow does not.

## Promote to External Testers

Ask Junior to promote a build, such as "promote TestFlight build 59". Junior:

1. Downloads the build's `testflight-notes-<build>` artifact from its
   `ios-beta.yml` run. The beta lane writes it when it uploads the build: what
   the app's What's New shows a tester who updates from the newest build in
   External Testers at that time. That is the `Upcoming` section, then each
   release after that build's version, by category. It comes from the
   changelog that the build bundles, so the text matches the app. The notes
   have no `Commit` line. Without an external build, they list the `Upcoming`
   section only. The artifact expires after 90 days.
2. Calls `appStoreConnect_promoteBuild` with those notes and the External
   Testers group. The tool sets the notes, gives the build to the group,
   submits it for Beta App Review, and checks that the build is in the group.
   The first build of each version gets a full review.

A build has one "What to Test" text, which every group sees.
