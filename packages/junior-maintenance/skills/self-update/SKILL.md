---
name: self-update
description: Update this junior-prod app to the latest published Junior release. Use when asked to self-update Junior, bump @sentry/junior and @sentry/junior-* dependencies, run safety checks, and open a PR ready for review.
disable-model-invocation: true
---

## Workflow

The bundled `scripts/self-update.mjs` does the fixed steps and prints one JSON object. Run it with Node from the app checkout root, by its path in this skill's directory. Do not repeat its steps by hand. If it prints `error`, report it. Do not retry auth failures.

### 1. Check

```bash
node <skill-dir>/scripts/self-update.mjs --check
```

Add `--target <version>` when the user asks for a version, and on every later check of the same target. Act on `status`:

- `up_to_date`: stop and report the version.
- `waiting`: npm does not serve `missing_packages` at `target` yet, often from security scanning or propagation delays. Leave app files unchanged. Call `watchTimer` with `after_ms: 900000` (15 minutes). Start its intent with `Run $self-update for target <target>`, so the timer Turn loads this skill, then name the missing packages and the wait number (for example `wait 1 of 4`). After `watchTimer` succeeds, call `noReply` in a separate call to end the Turn without a message. If `watchTimer` fails, report the failure. When the timer fires, run the check again with `--target <target>`. After the fourth wait, do not open an update PR: report "not yet available on npm" with the target and the missing packages. Missing packages alone do not prove a failed publish; do not republish or cut another release.
- `blocked`: npm versions in `missing_releases` have no GitHub release. Stop and report them. Do not substitute another source.
- `ready`: continue.

### 2. Release context

`releases` holds the GitHub release of each version after `current` up to `target`. Summarize the changes from their bodies. Do not read `CHANGELOG.md` or scrape PRs.

`breaking` lists the lines that release syntax marks as breaking. If any exist, call out manual review, but continue. `config_candidates` is only a keyword prefilter: read each body for changes that need app config work, including ones it missed, and drop the candidates that do not.

### 3. Apply

```bash
node <skill-dir>/scripts/self-update.mjs --apply --target <target>
```

It refuses uncommitted package file changes off the update branch. Then it switches to `build/update-junior-<target>`, adds uncovered Junior packages to `minimumReleaseAgeExclude`, runs `pnpm add -E` for each dependency section, installs with the frozen lockfile (repairing it once), and runs `pnpm check`, `pnpm typecheck`, and `pnpm build`. Do not edit versions in `package.json` by hand or use local `../junior` linking scripts.

### 4. Sync local config

If a new standalone `@sentry/junior-*` plugin package was added, add it to the app `plugins.ts` set passed to `defineJuniorPlugins(...)` and keep `juniorNitro({ plugins: "./plugins" })` pointed at that module. Exclude the base/runtime utility packages: `@sentry/junior`, `@sentry/junior-plugin-api`, `@sentry/junior-testing`.

```bash
node scripts/check-plugin-packages.mjs
```

Compare the consumer config with `apps/example` at `target_ref` to catch shape drift. Call `github_cloneRepository` with `repo: "getsentry/junior"`, `directory: "repos/junior-upstream"`, and `allow_ad_hoc: true`. Do not switch to a `junior` Workspace: the switch replaces the sandbox and removes this app checkout. Use the returned `path` as `<upstream>`. Choose `target_ref` from the version bump commit, then `target_published_at` from step 1, then `origin/main` as approximate. Choose `old_ref` the same way for `current`:

```bash
git -C <upstream> fetch --deepen=200 origin main
git -C <upstream> log --oneline -S'"version": "<target>"' -- packages/junior/package.json
git -C <upstream> rev-list -n 1 --before="<target_published_at>" origin/main
git -C <upstream> checkout <target_ref>
git diff --no-index -- <upstream>/apps/example/nitro.config.ts nitro.config.ts
git diff --no-index -- <upstream>/apps/example/plugins.ts plugins.ts
git diff --no-index -- <upstream>/apps/example/server.ts server.ts
```

Ignore app-local values. Apply only obvious low-risk fixes; put ambiguous drift in the PR body. For `package.json`, compare only build tooling (`nitro`, `jiti`, `typescript`), not plugin dependency lists or pins.

For `vercel.json`, do not normalize the whole file against the example. Use upstream diff-backed changes when possible:

```bash
git -C <upstream> diff <old_ref>..<target_ref> -- apps/example/vercel.json
```

Only act on Junior-owned deployment requirements proven by that diff or by release notes/docs. If `old_ref` is unavailable, target-only example entries are context, not proof; mark the review approximate and leave a manual inbox item when needed.

### 5. Verify

If step 4 or a fix changed files, run `--apply` again. It reuses the branch and runs the checks again. In the last `--apply` result:

- `off_target` must be empty, and `lockfile_changed` must be true.
- Explain each entry of `unexpected_files`, or remove it.
- Fix update-related `checks` failures. Disclose pre-existing or environment failures.

### 6. Commit

Stage the changed files and commit with `commit_message`.

### 7. Push and open/update PR

Open the PR ready for review, not as a draft. If an existing update PR is a draft, mark it ready for review. Include version change, release summary with links to the GitHub releases, config comparison findings, optional workspace/plugin/vercel changes, and unexpected diffs. Put local check results in the final user report. Add **Manual review required** when breaking changes, unresolved config drift, approximate Vercel review, or failed checks exist.

After merge, if deployment follow-up is needed, use `github_getDeployment` for the merged commit and watch the suggested deployment events.

## Stop conditions

- `--check` still reports `waiting` after four waits, or reports `blocked`.
- The frozen install still fails after the lockfile repair.
- Checks fail for non-pre-existing, non-environment reasons and no safe config fix is available from step 4.
- `off_target` is not empty, or `lockfile_changed` is false.
- Example app comparison reveals a breaking plugin signature change whose required values cannot be inferred from the existing consumer config.
