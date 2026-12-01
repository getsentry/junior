The stack removes the installed app (#4662). The eval global setup, the eval egress proxy, the snapshot warmup, and the per-test eval setup are its last readers in `packages/junior-evals`, so they stop reading it here.

- `startEvalEgress` takes `app` in its options. The proxy uses that app for the plugin credentials it adds to sandbox requests. The global setup passes the app that it creates, so it no longer installs it.
- `warmSandboxSnapshot(app, packages)` builds its catalog copy from the given app and does not install the copy. Snapshot creation builds its own app from the plugin set, and the warmup reads and writes the snapshot cache through the copy. The unit test checks that the plugin set gives the scenario's dependency profile.
- The `beforeEach` in `src/setup.ts` that clears the user cache builds a state adapter from the environment and closes it after the clear. That is the same Redis and key prefix that the installed app used.

Refs #4662, #4494
