---
title: Sandbox Snapshots
description: How Junior prepares sandbox runtime dependencies declared by plugins.
type: reference
summary: Understand when snapshot warmup runs, what invalidates a snapshot, and how to verify rebuilds.
prerequisites:
  - /extend/
related:
  - /cli/snapshot-create/
  - /operate/observability/
  - /operate/reliability-runbooks/
---

Junior plugins can declare sandbox runtime dependencies such as npm CLIs, system packages, and postinstall commands. Junior turns those declarations into a single runtime dependency profile and stores the resolved Vercel Sandbox snapshot in Redis.

## When snapshots are used

On Vercel, every sandbox starts from a snapshot. The profile always includes Junior's core tools, plus the runtime dependencies and postinstall commands of loaded plugins. A Workspace adds its repository contents.

The scaffolded build runs snapshot warmup on every deploy. You do not run it by hand:

```json title="package.json"
{
  "scripts": {
    "build": "junior snapshot create && nitro build"
  }
}
```

## Snapshot profile

Junior computes the snapshot profile from its global baseline and loaded plugin declarations. The baseline provides Docker, Docker Compose, `junior-ensure-docker` (starts `dockerd` after snapshot boot), and other core command-line tools. Nested containers need that daemon start because snapshots keep packages and files, not a running Docker process.

| Input                | Source                                                                |
| -------------------- | --------------------------------------------------------------------- |
| Runtime              | Vercel Sandbox image, currently `vercel/sandbox/node:24`.             |
| npm dependencies     | Global and plugin `runtime-dependencies` entries with `type: npm`.    |
| system dependencies  | Global and plugin `runtime-dependencies` entries with `type: system`. |
| postinstall commands | Global and plugin `runtime-postinstall` entries.                      |
| Workspace recipe     | Repository providers, identifiers, and setup script.                  |
| manual rebuild epoch | `SANDBOX_SNAPSHOT_REBUILD_EPOCH`, when set.                           |

Any change to those inputs produces a new profile hash and a new snapshot.

## Repository Workspaces

Junior stores install-wide Workspace recipes and their repositories in SQL. The agent reads this configuration when it lists a Workspace, resumes an active Workspace, or starts a switch.

Manage recipes from the authenticated dashboard at `/system/workspaces`, or through the `/api/workspaces` REST routes. Each recipe has a stable name, optional setup script, optional vCPU count, and one or more repositories. Junior loads `AGENTS.md` from each repository checkout and labels those instructions with the related directory.

When a Workspace repository has an `.envrc`, Junior loads it with [direnv](https://direnv.net/) for each command that starts in the repository or runs `cd` into it. The command gets the repository's `PATH` and environment variables, such as `NODE_OPTIONS`. Junior approves only the `.envrc` content on the branch that the Workspace checks out. A changed `.envrc`, or one in a repository that Junior clones later, stays blocked until `direnv allow` runs. The setup script does not load `.envrc`.

Junior builds one complete snapshot for each selected Workspace. The build installs runtime dependencies, prepares repositories, runs the setup script, and then captures the snapshot. The first switch starts that build in the background and returns `building` with a temporary subscription for ready and failed events. After the ready event, Junior switches to the Workspace. A later switch to another Workspace cancels the pending one. Later switches reuse the snapshot until its floating profile becomes stale.

After a successful Workspace prepare, Junior records the current snapshot id, generation time, build duration, size in bytes when the provider reports it, and profile hash on the Workspace SQL row. The dashboard Workspace details page reads those fields. Repository or setup-script changes clear the recorded snapshot so the page does not show stale build data. Renames and vCPU changes preserve it because the Workspace name and size are not part of the snapshot profile.

Provider plugins prepare repositories through Junior's host egress proxy. Junior removes the credential route before it runs the setup script and captures the snapshot. Real provider credentials do not enter the Sandbox or the captured snapshot.

## Cache and rebuild behavior

The hot snapshot registry is stored in Redis by profile hash for locks and fast reuse across instances. Junior serializes rebuilds for the same profile so concurrent builds do not create duplicate snapshots. Workspace operator facts for the dashboard live in SQL, not Redis.

Rebuilds happen when:

- the profile hash is new
- the cached snapshot is missing or stale
- `SANDBOX_SNAPSHOT_REBUILD_EPOCH` changes
- floating dependency selectors are older than `SANDBOX_SNAPSHOT_FLOATING_MAX_AGE_MS`

The default floating dependency max age is seven days. Set `SANDBOX_SNAPSHOT_FLOATING_MAX_AGE_MS=0` only when you intentionally want floating dependencies rebuilt every time.

## Build resources

Snapshot builds use `SANDBOX_VCPUS` because `junior snapshot create` runs before app initialization. Set it when dependency installation needs more CPU or memory than the Vercel Sandbox default. Runtime sandboxes should normally use `createApp({ sandbox: { vcpus } })`. Each vCPU provides 2 GB of memory, so a value of `4` creates an 8 GB sandbox.

A Workspace recipe can set its own vCPU count. Junior uses that value for the Workspace snapshot build and for each sandbox that starts from the Workspace snapshot. It takes precedence over the app setting and `SANDBOX_VCPUS`. Use it when one Workspace, such as a large monorepo, needs more memory than the others. For example, `8` gives that Workspace 16 GB. The dashboard Workspaces page shows the default Sandbox size and the size of each Workspace.

Leave the variable unset to use the Vercel default. Requested vCPU counts must be supported by the deployment's Vercel plan; unsupported values cause sandbox creation to fail.

## Failure behavior

Warmup snapshot failures are deploy blockers. A lazy Workspace snapshot failure stops that switch and leaves the current Sandbox active. Junior does not continue with partially prepared contents.

Check these first:

| Symptom                          | First check                                                    |
| -------------------------------- | -------------------------------------------------------------- |
| `OIDC missing`                   | Vercel OIDC is available during build.                         |
| Redis registry errors            | `REDIS_URL` is available during build.                         |
| CLI not found in turns           | Plugin runtime dependency declaration and snapshot build logs. |
| Browser or binary launch failure | Runtime postinstall command ran successfully.                  |

## Verify

Open the build log of the latest deploy. Confirm the snapshot line includes `Sandbox snapshot create complete` and that dependency counts match the enabled plugins.

## Next step

Use [junior snapshot create](/cli/snapshot-create/) for command details, then monitor snapshot behavior from [Observability](/operate/observability/).
