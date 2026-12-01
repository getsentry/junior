The other 44 integration test files in `tests/integration/` read the installed app with `getAppContext()`. Each of them builds an app, patches the config, installs a context, or calls a fixture that installs one. Each read now goes to the app that was installed at that point:

- After a call that installs an app in the same test or hook, the read goes to the app that the call returned.
- In a describe whose `beforeEach` installs the app, the read goes to a describe-level `let` that holds it.
- In a helper, the read goes to an `app` parameter, and each caller passes the app that it holds. A helper that installs an app returns it.
- Any other read goes to `testApp()` from a file-scope `const testApp = useAppContext()`.

After this PR, no file in `tests/integration/` outside its subfolders calls `getAppContext()`.

### Review guide

The commits touch different files, so each one can be read alone. The first four were made by a codemod and then formatted with oxfmt. The last three were made by hand, because the codemod could not tell which app a read meant.

1. Helpers only (3 files): the helpers take the app, and the tests pass `testApp()`.
2. `createApp` and `createGitHubApp` (12 files).
3. `patchConfig` and `useConfig` (9 files). Each read goes to the configured copy that the call returned. In `operator-sql-tool`, the `toolNames` closure takes the app, because the test calls it before and after the patch.
4. Fixtures that install an app, such as `installTestSkills`, `installTestAppContext`, and `useGitHubEvents` (10 files).
5. Helpers that build an app and left it installed: `prepare`, `fireTimer`, and `runTurns`. They now return the app. `runTurns` patches the bot config with `useConfig` itself instead of through `createAgent`'s `botConfig`, which makes the same patch.
6. Apps installed partway through a test. In `event-automation-blocking`, the closures read a `let` that holds the skills app until the test removes the skills, and then the describe app. In `annotation-cards`, each `patchConfig` builds on the app that the one before it returned.
7. Tests that call `vi.resetModules`. `installFreshAppContext` returns the app built on the fresh module copies. Reads that went through a dynamic import of `@/app/context` now read that app. Reads that went through the static import, which is the copy from before the reset, read `testApp()`.

Bare `patchConfig` and `useConfig` calls that no later read uses are not changed here. They go with the PR that deletes `installAppContext`.

### Ratchets

No ratchet changes. Test files are not in the `no-host-globals` baseline.

Refs #4662, #4494
