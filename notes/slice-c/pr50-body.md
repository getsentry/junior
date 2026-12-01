This is the last step of #4662: nothing reads the installed app context anymore, so the install goes away. Each caller now holds the context that it runs in, and closing a context no longer has to put another one back.

**Runtime**
- `createApp` builds its context and returns it. It no longer installs the context or puts back the one it replaced on close. A failed startup still closes the context.
- `withCliAppContext` builds the context for one command and closes it when the command ends.
- `getAppContext`, `installAppContext`, and the module slot behind them are deleted from `src/app/context.ts`. The `no-host-globals` and `no-module-state` baselines drop `app.ts`, `app/context.ts`, and `cli/context.ts`. The rule still rejects both names.

**Evals**
- `startEvalEgress({ app })` and `warmSandboxSnapshot(app, packages)` take the app instead of reading the installed one, so the eval global setup no longer installs its app.
- The per-test `beforeEach` in `src/setup.ts` that clears the user cache builds a state adapter from the environment and closes it after the clear.

**Test fixtures**
- `installTestAppContext` and `installFreshAppContext` become `createTestAppContext` and `createFreshAppContext`. Each closes its context when the test ends. The walk that closed every context installed above a test context is gone.
- Tests that call `createApp` now close that app themselves: through the new `createTestApp` fixture in `tests/fixtures/test-app.ts`, or with `onTestFinished` in the files that import `createApp` after a module reset. Before, the test context's teardown closed them. `createTestApp` lives in its own file so that the app-context fixture does not load the whole app.
- Test contexts take their config only from the suite config, `process.env`, and the test's input. They no longer copy the config of whatever context was installed. Only the heartbeat test relied on that, and it now passes its env to both apps.
- `useConfig`, `patchConfig`, and `installTestSkills` return their copy without installing it.
- The integration and eval setup file is now `integration-database-setup.ts`. It only resets the database, because each test builds its own context.
- `app-context-lifecycle` and `app-context-teardown` tests now cover what is left: a closed app fails every use of its SQL pool and state, and a test closes its apps in reverse order when it ends.

**Breaking:** `getAppContext` and `installAppContext` were internal to `@/app/context` and not exported from the package, so nothing public changes.

Refs #4662, #4494
