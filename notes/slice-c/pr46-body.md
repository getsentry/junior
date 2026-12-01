`createTestThread` in `tests/fixtures/slack-harness.ts` read the installed app on every state read and write, through a dynamic import of `@/app/context`. The dynamic import let it find the fresh app after `vi.resetModules`. It now takes the app as its first argument and uses that app's state.

Each caller passes the app that it holds:

- Tests that build a fresh app with `createRuntime`, in `attachment-media-behavior` and `bot-image-hydration`, pass the app that `createRuntime` returned. When a test builds two runtimes, each thread gets the app of its own runtime.
- The `slack-runtime` test that patches the config passes the configured copy.
- All other callers pass `testApp()`. `slack-harness.test.ts` keeps the app that its existing `useAppContext()` call returns.

### Ratchets

| Ratchet | Before | After |
| --- | --- | --- |
| `test-architecture` `runtime-config-mutation` | 67 | 66 |

Refs #4662, #4494
