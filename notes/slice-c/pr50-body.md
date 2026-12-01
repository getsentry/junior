This is the last step of #4662: nothing reads the installed app context anymore, so the install goes away. Each caller now holds the context that it runs in, and closing a context no longer has to put another one back.

**Runtime**
- `createApp` builds its context and returns it. It no longer installs the context or puts back the one it replaced on close. A failed startup still closes the context.
- `withCliAppContext` builds the context for one command and closes it when the command ends.
- `getAppContext`, `installAppContext`, and the module slot behind them are deleted from `src/app/context.ts`. The `no-host-globals` and `no-module-state` baselines drop `app.ts`, `app/context.ts`, and `cli/context.ts`. The rule still rejects both names.

**Evals**
- `startEvalEgress({ app })` and `warmSandboxSnapshot(app, packages)` take the app instead of reading the installed one, so the eval global setup no longer installs its app.
- The per-test `beforeEach` in `src/setup.ts` that clears the user cache builds a state adapter from the environment and closes it after the clear.

**Test fixtures**
- `installTestAppContext` and `installFreshAppContext` become `createTestAppContext` and `createFreshAppContext`. Each closes its context when the test ends, so the walk that closed every context installed above a test context is gone.
- A test that calls `createApp` now closes that app itself, through the new `createTestApp` fixture in `tests/fixtures/test-app.ts`, or with `onTestFinished` where it imports `createApp` after a module reset. `createTestApp` has its own file so that the app-context fixture does not load the whole app.
- Test contexts take their config only from the suite config, `process.env`, and the test's input, not from whatever context was installed.
- `useConfig`, `patchConfig`, and `installTestSkills` return their copy without installing it.
- The integration and eval setup file is now `integration-database-setup.ts`. It only resets the database, because each test builds its own context.

**Breaking:** None. `getAppContext` and `installAppContext` were internal to `@/app/context` and were not exported from any `@sentry/junior` entry point.

Refs #4662, #4494
