---
title: Existing App
description: Add Junior runtime routes to an existing Hono or Nitro app.
type: tutorial
summary: Wire Junior into an existing host without losing the supported route and plugin contract.
prerequisites:
  - /reference/handler-surface/
related:
  - /start-here/quickstart/
  - /start-here/slack-app-setup/
  - /reference/config-and-env/
---

Use this path when you already have a Hono or Nitro app and want Junior to own the Slack runtime routes inside it.

The safest integration is still the scaffolded shape: a dedicated server entrypoint that exports the `app` that `createApp()` returns, plus `juniorNitro()` in Nitro config.

## Add the server entrypoint

Create a Junior server module:

```ts title="server.ts"
import { initSentry } from "@sentry/junior/instrumentation";
initSentry();

import { createApp } from "@sentry/junior";
import { plugins } from "./plugins.ts";

const { app } = await createApp({
  allowedDomains: ["example.com"],
  plugins,
});

export default app;
```

`initSentry()` sets up Sentry and Junior's logging. Call it once, before
`createApp()`. If it did not run, `createApp()` throws.

Replace `example.com` with your company's email domain. Only Slack users and
dashboard sign-ins on [allowed domains](/reference/config-and-env/#allowed-domains)
can use Junior.

`createApp()` mounts the supported Junior routes listed in [Route & Handler Surface](/reference/handler-surface/).

## Add Nitro wiring

Create a runtime-safe plugin set and point `juniorNitro()` at it so app files
and declared plugin packages are copied into the deployment bundle:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior";
import { sentryPlugin } from "@sentry/junior-sentry";

export const plugins = defineJuniorPlugins([sentryPlugin()]);
```

```ts title="nitro.config.ts"
import { defineConfig } from "nitro";
import { juniorNitro, withSentryConfig } from "@sentry/junior/nitro";

const config = defineConfig({
  modules: [
    juniorNitro({
      plugins: "./plugins",
    }),
  ],
  routes: {
    "/**": { handler: "./server.ts" },
  },
});

export default withSentryConfig(config, {
  authToken: process.env.SENTRY_AUTH_TOKEN,
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
});
```

`juniorNitro()` bundles the bot name, the plugin set, the dashboard options,
and the system prompts into the build. `createApp()` reads them from the build
that bundles your server. To give `createApp()` a different build, pass
`build`. Without a build, such as in `nitro dev`, each Turn builds its system
prompt from the plugins and the files in `app/`.

`withSentryConfig` uploads source maps to Sentry when the build has
`SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, and `SENTRY_PROJECT`. Import it from
`@sentry/junior/nitro`. Do not add `@sentry/nitro` or `@sentry/node` to your
app. Junior pins their versions, and a different version cannot use the Sentry
client that `initSentry()` creates.

Your app owns the `nitro` dependency. `@sentry/junior` lists the Nitro versions
that it supports as a peer dependency. Use one of those versions. If your
version is not in that list, your package manager shows a peer dependency
warning.

If your existing app already owns routes, make sure the Junior Hono app still receives the paths under `/api/webhooks`, `/api/oauth/callback`, `/api/internal/agent-dispatch`, `/api/internal/agent/continue`, `/api/internal/plugin/tasks`, `/api/internal/heartbeat`, and `/health`. Do not split those routes across independent runtime instances. When mounted, `@sentry/junior-dashboard` owns `/`, `/conversations`, `/conversations/*`, `/locations`, `/locations/*`, `/people`, `/people/*`, `/system`, `/system/*`, `/_junior/dashboard/assets/*`, `/auth/login`, `/api/auth/*`, and the authenticated product API routes `/api/health`, `/api/runtime`, `/api/plugins`, `/api/plugins/*`, `/api/plugin-reports`, `/api/skills`, `/api/skills/*`, `/api/threads`, `/api/threads/*`, the deprecated `/api/conversations` and `/api/conversations/*`, `/api/locations`, `/api/locations/*`, `/api/people`, `/api/people/*`, `/api/config`, and `/api/me`.

Some packages export runtime hooks instead of `plugin.yaml`. Add those
plugin factories to the same `plugins.ts` set. For example, see
[GitHub Plugin](/extend/github-plugin/) for the `githubPlugin()` setup.
Scheduled automations are built in; see [Automations](/concepts/automations/).

## Add app files

Junior expects app context and local extension files under `app/`:

```text
app/
├── SOUL.md
├── WORLD.md
├── DESCRIPTION.md
├── skills/
└── plugins/
```

Keep provider setup in plugin manifests and env vars, not in skill prose.

`createApp()` finds these files from the working directory. If the server
starts in another directory, pass `paths`. Give all four fields:

```ts title="server.ts"
const root = "/srv/my-app";

const { app } = await createApp({
  allowedDomains: ["example.com"],
  paths: {
    cwd: root,
    home: `${root}/app`,
    skillRoots: [`${root}/app/skills`],
    pluginRoots: [`${root}/app/plugins`],
  },
  plugins,
});
```

| Field         | Use                                                                 |
| ------------- | ------------------------------------------------------------------- |
| `cwd`         | The directory that plugin packages and the dashboard resolve from.  |
| `home`        | The directory with `SOUL.md`, `WORLD.md`, and `DESCRIPTION.md`.     |
| `skillRoots`  | The skill directories of the app. Built-in skills load before them. |
| `pluginRoots` | The directories of app-local plugins.                               |

A `juniorNitro()` build reads the system prompt files at build time, from the
`app/` directory in its `cwd` option.

## Add the build steps

A scaffolded app gets migrations and snapshot warmup from its build. Add the
same steps to your app. Set the build script:

```json title="package.json"
{
  "scripts": {
    "build": "junior snapshot create && nitro build"
  }
}
```

On Vercel, set the build command in `vercel.json` so each deploy migrates the
database first:

```json title="vercel.json"
{
  "framework": "nitro",
  "buildCommand": "pnpm exec junior upgrade && pnpm build"
}
```

On another host, run `pnpm exec junior upgrade` before you start the new
release.

## Verify integration

Apply the schema to your local database, then run the same checks as a
scaffolded app:

```bash
pnpm exec junior upgrade
pnpm exec junior check
pnpm dev
curl http://localhost:3000/health
```

Then complete [Slack App Setup](/start-here/slack-app-setup/) and verify one real Slack mention.

## Next step

Review [Config & Environment](/reference/config-and-env/) before deploying, then follow [Deploy to Vercel](/start-here/deploy-to-vercel/).
