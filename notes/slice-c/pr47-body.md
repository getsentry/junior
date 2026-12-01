Eval fixtures and harnesses in `packages/junior-evals` stop reading the installed app. They take the app from the caller instead.

- **Fixtures.** The fixtures in `src/fixture/` that seed or read the database and state take the app as their first argument. Examples are `insertMemory`, `insertScheduledAutomation`, `readMemories`, and `connectGoogleAccount`. Eval tests pass the new `app` test fixture from `src/fixture/test.ts`, which also exports the `AppContext` type for helpers in eval files. Inside the agent fixture, calls pass the app of the current deployment, which is the app that `createApp()` installed before this change.
- **The `app` test fixture.** The agent runs on its own app, and the test's `app` is a second app that is built from the same environment. Both apps use the same Postgres database and Redis prefix. So a read after `run()`, such as `readMemories` or `savedAgentHistory`, sees the rows that the agent wrote, the same as when it read the agent's installed app.
- **Harnesses.** The catch-up, Inbox reply, PR description, and Guardian harnesses read the app from a getter. Each eval file gets the getter from `useAppContext()` and builds its suite options with `createGuardianEvals(testApp)` or the matching function, under the old name, so the `describeEval` calls do not change. The tool search harness takes the fast model id from the app that it creates already.

`src/setup.ts`, `src/eval-egress.ts`, and `src/snapshot-warmup.ts` still read the installed app. They depend on which app is installed at a given time, so they change in the PR that deletes the install.

Refs #4662, #4494
