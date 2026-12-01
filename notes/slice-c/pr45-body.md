Two CLI component tests read the installed app with `getAppContext()`.

- `chat-cli` reads the app from the `deps` that the CLI passes to `runLocalAgentTurn`. That is the app the command built, so the test checks the same config and plugins as before.
- `cli-app-context` checked that background work saw the CLI context as the installed one. It now checks the thing that the installed-context check stood for: `withCliAppContext` closes its context only after its background work ends. The two error tests keep their error checks, and no longer check that the previous context comes back. The PR that deletes `installAppContext` removes that install from `withCliAppContext`.

### Ratchets

No ratchet changes. Test files are not in the `no-host-globals` baseline.

Refs #4662, #4494
