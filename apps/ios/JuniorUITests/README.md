# JuniorUITests

Screenshots of the app against the mock server. Start the mock server
first, as `../README.md` shows.

```bash
apps/ios/scripts/sim.sh shots /tmp/junior-shots "home|/|dark" "inbox|/inbox|light"
```

A shot is `name|dashboard path|theme`. With a text after the theme, such as
`|Working hours`, the shot waits for that text and swipes up the scroll view
that has it. The run fails if the text does not show. The app opens the path
like the web router does. `?drawer=1` opens the drawer; `?details=1` and `?rename=1` open a
Thread's details and rename prompt. `scripts/screenshots.sh` takes the
set of main screens that CI saves.

CI takes screenshots only on a manual run of the `iOS` workflow. For a change
that people see in the app, run it on `main` and on the branch, and compare the
artifacts. Do not run it for other changes.

The app has no UI journey tests. Put logic in `Packages/JuniorKit`, and test
it there.
