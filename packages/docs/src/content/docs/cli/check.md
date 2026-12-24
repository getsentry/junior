---
title: "junior check"
description: "Validate Junior content and deployment config before build or deploy."
type: reference
prerequisites:
  - /start-here/quickstart/
related:
  - /concepts/skills-and-plugins/
  - /extend/
  - /cli/init/
  - /cli/snapshot-create/
  - /cli/upgrade/
---

`junior check` validates local app content, installed plugin package content, and Junior deployment config before build or deploy. It only checks plugin and skill content under `app/` and installed packages, and it only runs app-file checks when the target already looks like a Junior app.

## Usage

Run it from your app root:

```bash
pnpm exec junior check
```

## Extended usage

You can also point it at another app directory:

```bash
pnpm exec junior check packages/my-bot
```

The command accepts zero or one directory argument.

## Validation

`junior check` validates the plugin and skill files under `app/`:

- `app/plugins/<plugin>/plugin.yaml`
- `app/plugins/<plugin>/skills/<skill>/SKILL.md`
- `app/skills/<skill>/SKILL.md`

It also checks installed package dependencies that contain Junior plugin content:

- `node_modules/<package>/plugin.yaml`
- `node_modules/<package>/plugins/<plugin>/plugin.yaml`
- package `skills/` directories

For each file it validates:

- Plugin manifest schema
- Skill frontmatter schema
- Skill name matches the containing directory
- Duplicate plugin names
- Duplicate skill names across app and plugin skill roots
- Skill length: a skill must load within the 16,000-character tool result cap, or the model does not see its middle. Move details to `references/`.

For official `@sentry/junior-*` plugin packages, the command warns when the installed package version differs from `@sentry/junior`. This catches partial updates without requiring migration-specific checks.

The command also compares literal `configDefaults` keys in app source files with discovered plugin content. Unknown keys emit a warning without failing validation. Runtime startup performs the authoritative check against the configured plugin set.

When the target already contains Junior app markers such as `app/SOUL.md`, `app/WORLD.md`, `app/DESCRIPTION.md`, `app/skills/`, or `app/plugins/`, the command also checks the app-root Markdown files:

- `app/SOUL.md` for assistant personality. Missing emits a warning.
- `app/WORLD.md` for operational context. Missing emits a warning.
- `app/DESCRIPTION.md` for the user-facing app description. Missing emits a warning.
- Other `app/*.md` files are allowed and stay available at runtime as optional sandbox reference documents.

If a skill file has frontmatter but no instructions after it, the command emits a warning instead of failing.

For Nitro/Vercel apps, the command checks deployment wiring when it sees Junior markers such as `@sentry/junior`, `juniorNitro()`, or app content files. It fails when `nitro.config.ts` omits `juniorNitro()`, because that module emits Junior's heartbeat cron and Vercel Queue triggers into the Nitro build output. It also fails when root `vercel.json` targets `functions["api/internal/agent/continue.ts"]`; Nitro does not deploy that source file as a Vercel function.

Root `vercel.json` heartbeat crons emit a warning. Heartbeat routing comes from `juniorNitro()` via `/api/internal/heartbeat` in `.vercel/output/config.json`, so a root cron can drift from the deployed Nitro config.

## Skill findability

When the app root contains `skill-findability.json`, the command also checks that a keyword search finds each listed skill. The file maps a skill name to the requests that should find it:

```json
{
  "triage-incident": ["checkout is 500ing in prod", "what changed before the error spike"],
  "linear": ["file a Linear ticket for this bug"]
}
```

For each request, the command searches the deployment's skills, catalog tools, and MCP providers with the keyword search that `searchTools` falls back to. It fails when the skill is not in the top 3 results. It also fails when a listed skill does not exist or the model cannot load it. Without the file, the check does not run.

The check builds the tools from the plugins in `plugins.ts`, so the app config must load: set `JUNIOR_ENCRYPTION_KEYS` and `DATABASE_URL`. The check opens no database connection and decrypts nothing, so a test key and a placeholder URL such as `postgresql://ci:ci@localhost/ci` work in CI. Tools whose plugins need credentials that are not set are not in the search. The check is deterministic and calls no model.

## Example output

Successful validation:

```text
Checking /repo
✓ app files
✓ plugin demo
  └─ ✓ skill demo-helper
✓ app skills
  └─ ✓ skill repo-local
✓ Validation passed (1 plugin manifest, 2 skill directories checked).
```

Validation failure:

```text
Checking /repo
✓ app files
✓ plugin demo
✖ app skills
  └─ ✖ skill repo-local
✖ error: /repo/app/skills/repo-local/SKILL.md: name "helper" must match directory "repo-local"
junior command failed: Validation failed (1 error, 1 plugin manifest, 1 skill directory checked).
```

## Verification

1. Run `pnpm exec junior check` from the app root, or pass the app path explicitly.
2. Confirm the command prints `Validation passed` or only expected `warning:` lines.
3. Fix any reported errors before build or deploy.

## Next step

After validation passes, deploy. The build runs [junior snapshot create](/cli/snapshot-create/) for sandbox dependencies. Or return to [Plugins](/extend/) to keep extending the app surface.
