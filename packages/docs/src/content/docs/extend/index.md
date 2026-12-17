---
title: Plugins
description: Choose, install, and register Junior plugins.
type: tutorial
summary: Add packaged or app-local integrations to a Junior app.
prerequisites:
  - /start-here/quickstart/
related:
  - /extend/build-a-plugin/
  - /concepts/skills-and-plugins/
  - /reference/runtime-commands/
---

Plugins add provider manifests, credentials, tools, runtime hooks, background
work, and optional skills. A manifest is a file that describes a plugin. A
runtime hook lets the plugin run code in the Junior app. Use a packaged plugin
when one exists. Build a custom plugin only when the app needs a new provider or
fixed behavior that code must control.

## Choose a plugin

| Plugin                                         | Use it for                                    |
| ---------------------------------------------- | --------------------------------------------- |
| [Agent Browser](/extend/agent-browser-plugin/) | Browser automation                            |
| [Amplitude](/extend/amplitude-plugin/)         | Product analytics queries                     |
| [Cloudflare](/extend/cloudflare-plugin/)       | Cloudflare resources and APIs                 |
| [Datadog](/extend/datadog-plugin/)             | Logs, metrics, and incidents                  |
| [Excalidraw](/extend/excalidraw-plugin/)       | Diagrams, charts, boards, and slides          |
| [Figma](/extend/figma-plugin/)                 | Figma frames and design details (read-only)   |
| [TTS](/extend/tts-plugin/)                     | Gemini narration through Vercel AI Gateway    |
| [GitHub](/extend/github-plugin/)               | Repository, issue, and pull-request workflows |
| [Hex](/extend/hex-plugin/)                     | Hex projects and runs                         |
| [Linear](/extend/linear-plugin/)               | Issues, projects, and issue webhooks          |
| [Maintenance](/extend/maintenance-plugin/)     | Repository maintenance workflows              |
| [Notion](/extend/notion-plugin/)               | Notion content                                |
| [PagerDuty](/extend/pagerduty-plugin/)         | On-call, schedules, and incidents (read-only) |
| [Restream](/extend/restream-plugin/)           | Live stream events, chat, and recordings      |
| [Sentry](/extend/sentry-plugin/)               | Sentry issues, telemetry, and issue webhooks  |
| [Vercel](/extend/vercel-plugin/)               | Vercel projects and deployments               |
| [Vimeo](/extend/vimeo-plugin/)                 | Private video uploads and processing status   |
| [X](/extend/xdotcom-plugin/)                   | Public X posts and accounts (read-only)       |

## Install packaged plugins

Install only the packages the app needs:

```bash
pnpm add @sentry/junior @sentry/junior-github @sentry/junior-sentry
```

Create one plugin set for local development and production builds:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior/plugins";
import { githubPlugin } from "@sentry/junior-github";
import { sentryPlugin } from "@sentry/junior-sentry";

export const plugins = defineJuniorPlugins([
  githubPlugin({
    botNameEnv: "GITHUB_APP_BOT_NAME",
    botEmailEnv: "GITHUB_APP_BOT_EMAIL",
  }),
  sentryPlugin(),
]);
```

Point Nitro at the plugin module:

```ts title="nitro.config.ts"
import { defineConfig } from "nitro";
import { juniorNitro } from "@sentry/junior/nitro";

export default defineConfig({
  preset: "vercel",
  modules: [juniorNitro({ plugins: "./plugins" })],
  routes: {
    "/**": { handler: "./server.ts" },
  },
});
```

Pass the same set to the app:

```ts title="server.ts"
import { createApp } from "@sentry/junior";
import { plugins } from "./plugins.ts";

const { app } = await createApp({ plugins });
export default app;
```

You can register a manifest-only plugin by package name. Plugins with runtime
hooks export a JavaScript function. Each provider page lists the required setup
and environment variables.

## Add an app-local plugin

App-local declarative plugins live under the app content root:

```text
app/plugins/<plugin-name>/
├── plugin.yaml
└── skills/
    └── <skill-name>/
        └── SKILL.md
```

Use this layout for app-specific provider settings or work that does not need
server hooks. Runtime hooks and host tools require a code plugin. Follow
[Build a Plugin](/extend/build-a-plugin/).

## Validate

Run validation before deploy:

```bash
pnpm exec junior check
```

The deploy build prepares sandbox dependencies with
[junior snapshot create](/cli/snapshot-create/). Its build log lists the
dependencies of each plugin.

## Next step

Open the provider page for credential setup, or follow
[Build a Plugin](/extend/build-a-plugin/) for a custom integration.
