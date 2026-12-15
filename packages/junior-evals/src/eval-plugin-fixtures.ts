import { generateKeyPairSync } from "node:crypto";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { githubPlugin } from "@sentry/junior-github";
import { sentryPlugin } from "@sentry/junior-sentry";

export function evalRuntimePlugins(
  packages: readonly string[],
): PluginRegistration[] {
  return [
    ...(packages.includes("@sentry/junior-github") ? [githubPlugin()] : []),
    ...(packages.includes("@sentry/junior-sentry") ? [sentryPlugin()] : []),
  ];
}

const githubPrivateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();

export function evalGitHubEnv(): Record<string, string> {
  return {
    GITHUB_APP_ID: "12345",
    GITHUB_INSTALLATION_ID: "67890",
    GITHUB_APP_PRIVATE_KEY: githubPrivateKey,
    GITHUB_APP_BOT_NAME: "junior-eval",
    GITHUB_APP_BOT_EMAIL: "12345+junior-eval[bot]@users.noreply.github.com",
  };
}
