# Junior for iOS

A native SwiftUI client for Junior, laid out like the dashboard (the `classic`
shell): Threads, the Inbox, Automations, and the drawer, in dark and light
themes. On a phone it has the mobile layout; on an iPad, each list shows beside
the open item. It uses only Junior's REST API at `/api` and its OAuth sign-in
at `/api/oauth`.

## Layout

| Path                    | What it holds                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| `Packages/JuniorKit`    | Logic with no UI: the REST client and OAuth, result models, Markdown, display rules, and the demo.            |
| `Junior`                | The app target: the app and its windows, the drawer and split layout, and the Changelog.                       |
| `Modules/`              | Static libraries the app links. `JuniorState` has the app and window state; `JuniorComponents` has shared views and `Theme/`, which mirrors the dashboard tokens; `JuniorInbox`, `JuniorThreads`, `JuniorAutomations`, and `JuniorSettings` each hold one area. `Modules/README.md` tells how CI builds each one once and links the app to it. |
| `JuniorStickers`, `JuniorShare`, `JuniorWidgets`, `JuniorNotifications` | The extensions that the app embeds: the Messages sticker pack, which has no code, the share sheet's Junior, the Inbox widgets, the Live Activity of a Thread's work, and the notification service that adds answer buttons to questions. |
| `JuniorUITests`         | Screenshots of the main screens against the mock server.                                                       |
| `JuniorSnapshotTests`   | Renders each SwiftUI `#Preview` to a PNG with `scripts/sim.sh snapshots <out-dir>`. Needs no mock server.      |
| `project.yml`           | The XcodeGen project. `Junior.xcodeproj` is generated and not committed.                                       |
| `Config/`               | Build settings, one xcconfig for the project and one for each target. `Signing.xcconfig` has the signing settings. |
| `fastlane/`             | The TestFlight betas and the External Testers promotion. `TestFlight.md` tells how they and their notes work. |
| `scripts/`              | `mock-server.mjs`, `bundle-mock-server.mjs`, `export-demo-data.mjs`, `xcbuild.sh`, `sim.sh`, `device.sh`, `generate-icons.mjs`, and the CI steps in `.github/workflows/ios*.yml`. |

Each screen calls REST routes (`listThreads`, `getThread`, `sendThreadMessage`,
…, in `RESTRoute.swift`); their result types mirror the result schemas in
`packages/junior/src/api/mcp`, which the REST operations share.
What the API lacks (answering an Inbox item, changing an Automation, the
event log) opens the dashboard in the default browser.

## Run it

1. Build the dashboard and start the mock server. It serves a mock of
   the REST API and its OAuth endpoints on `http://127.0.0.1:4317`, backed
   by the dashboard's mock data:

   ```bash
   make -C apps/ios mock-server
   ```

2. Run the logic tests on macOS. They need no simulator:

   ```bash
   cd apps/ios/Packages/JuniorKit && swift test
   ```

3. Take screenshots as `JuniorUITests/README.md` shows.

In `apps/ios`, `make init` installs the tools and `make xcode` makes and opens the Xcode project.

### On an iPhone

Run `make signing` in `apps/ios` with `MATCH_PASSWORD` set, connect the
iPhone with Developer Mode on, and run `apps/ios/scripts/device.sh`. The iPhone
must be in the match development profile. Without access to the match repo, sign
with your own team in `apps/ios/Local.xcconfig`, as `Signing.xcconfig` shows.

### Machine rules

One simulator can use about 10 GB of memory. `sim.sh` takes a machine lock,
waits until no other simulator is booted and the CPU is idle, builds before it
boots, and deletes the device that it created. To use a simulator that is
already booted, set `JUNIOR_IOS_REUSE_UDID`; the script installs the app there,
removes it at the end, and does not shut that simulator down.

- Build and run only with `scripts/xcbuild.sh` and `sim.sh`.
- Do not shut down a simulator that you did not boot. Shut down one that you
  boot, and check `xcrun simctl list devices booted` before you finish.
- Do not clean-build or delete DerivedData or the shared cache to fix a build
  until you know the cause.

## Logs

Logs use the subsystem `io.sentry.junior`. Message text shows only in a debugger.
The Junior scheme runs without one: turn on Debug executable in the scheme
editor to attach it.
Stream with `log stream --level debug --predicate 'subsystem == "io.sentry.junior"'`,
use Console.app with the iPhone connected, or use Settings › Copy logs.

## Launch settings

`LaunchEnvironment` (`Modules/JuniorState`) names and describes each
environment variable that the app reads, such as `JUNIOR_SERVER` and
`JUNIOR_OPEN`. `LaunchArgument` does the same for each flag, such as
`-JuniorSignOut`; a flag is on when it is passed. The Junior scheme lists each
one, turned off. In debug builds, Settings › Debug menu changes the ones that
work while the app runs, and saves them. A setting passed at launch wins over a
saved value. The screenshots read `UITestEnvironment`, which the
JuniorUITests scheme lists.

## Sign-in

Sign-in is Junior's OAuth flow: authorization code with PKCE, Google
sign-in and the consent page in a browser sheet, and tokens in the Keychain
(an access token lasts an hour; refresh tokens rotate; a sign-in lasts 30
days). Every Junior knows this app's client, `JUNIOR_IOS_CLIENT` in
`packages/junior/src/api/oauth/client-metadata.ts`, so sign-in needs no
hosted Client ID Metadata Document. The redirect goes to
`junior-ios://oauth/callback`, which only this client may use. A server that
runs an older Junior rejects the app's client ID.

## Design sources

- Colors and type come from `packages/junior-dashboard/src/tailwind.css`
  (`Modules/JuniorComponents/Theme/Tokens.swift` and `Typography.swift`). Inter and Outfit are
  bundled under the SIL Open Font License.
- Icons are the dashboard's own Lucide icons, Octicons, and Slack and GitHub
  marks. Regenerate `Modules/JuniorComponents/Theme/IconPaths.swift` with
  `node apps/ios/scripts/generate-icons.mjs` after you add an icon name.
- The stickers come from `brand/`, the Seer mascots in getsentry/apple-apps,
  and getsentry/sentry `static/images`: the logo, the brand characters in
  `brandPageLayout/animated` at their `artworkLayers.ts` frame times, and
  `spot` art. Each is a 408x408 PNG or APNG under 500 KB. The iMessage App
  Icon is the app icon.

## Not in the public API

The API has Messages but no tool calls. Like tool calls, Event messages
(`events`) show only in the dashboard: each run of them is one link there. The
app opens at the latest message. The API has no attachment downloads, no spend, and
no way to answer an Inbox item or change an Automation; those open on the web.
