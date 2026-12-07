# TestFlight

## Betas

Each change to `apps/ios` that lands on `main` runs
`.github/workflows/ios-beta.yml`. It uploads a signed build to TestFlight for
the internal group. To make a beta of a branch, add the `trigger-ios-beta`
label to its pull request.

- **Version:** the latest server release tag, such as `0.333.0`. TestFlight
  sets the build number. Betas keep the same version until the next server
  release.
- **What to Test:** the subjects of the `(ios)` commits since that tag, then a
  `Commit <sha>` line. A promotion reads that line.
- **In-app changelog:** the beta adds the same commits as an `Upcoming`
  section to the root `CHANGELOG.md` that the app bundles. Craft writes the
  released sections at each server release, from the same pull request
  titles.

Only a commit whose subject has the `ios` scope, such as `feat(ios): …`, shows
in the notes or in the app. A pull request with another scope, such as
`ref(conversations)`, can change `apps/ios` and start a beta, but it does not
show.

## Promote to External Testers

In `apps/ios`, `make promote BUILD=59` runs
`.github/workflows/ios-promote.yml` with `gh`. Add `DRY_RUN=1` to only print
the notes in the run log. The workflow:

1. Finds the build and the newest other build in External Testers.
2. Sets the build's "What to Test" to the `(ios)` commits between the
   `Commit` lines of the two builds, across server releases. Without an
   earlier external build, the list starts at the build's release tag.
3. Gives the build to External Testers, which submits it for Beta App
   Review. The first build of each version gets a full review.

A build has one "What to Test" text, which every group sees.

The workflow runs on Linux. `junior-changelog` (`Packages/JuniorKit`)
depends only on `ChangelogFormat`, which uses only Foundation. Keep it that
way.
