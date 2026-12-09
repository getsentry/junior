import { defineJuniorPlugins } from "@sentry/junior";
import { exposureScanPlugin } from "@sentry/junior-exposure-scan";
import { githubPlugin } from "@sentry/junior-github";
import { googlePlugin } from "@sentry/junior-google";
import { hexPlugin } from "@sentry/junior-hex";
import { injectionScanPlugin } from "@sentry/junior-injection-scan";
import { linearPlugin } from "@sentry/junior-linear";
import { notionPlugin } from "@sentry/junior-notion";
import { sentryPlugin } from "@sentry/junior-sentry";
import { vercelPlugin } from "@sentry/junior-vercel";

process.env.GITHUB_APP_BOT_NAME ||= "sentry-junior[bot]";
process.env.GITHUB_APP_BOT_EMAIL ||=
  "264270552+sentry-junior[bot]@users.noreply.github.com";

export const plugins = defineJuniorPlugins([
  "@sentry/junior-agent-browser",
  "@sentry/junior-amplitude",
  "@sentry/junior-datadog",
  githubPlugin({
    botNameEnv: "GITHUB_APP_BOT_NAME",
    botEmailEnv: "GITHUB_APP_BOT_EMAIL",
  }),
  exposureScanPlugin(),
  googlePlugin(),
  hexPlugin(),
  injectionScanPlugin(),
  linearPlugin(),
  notionPlugin(),
  sentryPlugin(),
  vercelPlugin(),
]);
