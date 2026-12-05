# JuniorUITests

UI journeys and screenshots of the app against the mock MCP server. Start the
mock server first, as `../README.md` shows. Each test calls `POST /__reset` on
the mock server first, so writes do not carry over.

## UI tests

Run only the tests that the change needs, one suite or test at a time:

```bash
apps/ios/scripts/sim.sh ui-test NavigationUITests/testAnswerQuestion
```

## Screenshots

```bash
apps/ios/scripts/sim.sh shots /tmp/junior-shots "home|/|dark" "inbox|/inbox|light"
```

A shot is `name|dashboard path|theme`. The app opens the path like the web
router does. `?drawer=1` opens the drawer; `?details=1` and `?rename=1` open a
Conversation's details and rename prompt. `scripts/screenshots.sh` takes the
set of main screens that CI saves.

CI takes screenshots only on a manual run of the `iOS` workflow. For a change
that people see in the app, run it on `main` and on the branch, and compare the
artifacts. Do not run it for other changes.
