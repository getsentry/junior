import { onTestFinished } from "vitest";
import {
  defineJuniorPlugin,
  type PluginProviderAccount,
} from "@sentry/junior-plugin-api";
import type { JuniorDashboardOptions } from "@/app";
import type { AppContext } from "@/app/context";

/**
 * Register the eval OAuth provider with a `resolveOAuthAccount` hook through
 * the public app API. Its endpoints match the shared eval-oauth MSW handlers.
 * Pass `name` to register the same provider under another plugin name, and
 * `dashboard` to set the host dashboard options. Returns the app's context.
 */
export async function createEvalProviderAccountApp(
  account: PluginProviderAccount,
  {
    name = "eval-oauth",
    dashboard,
  }: { name?: string; dashboard?: JuniorDashboardOptions } = {},
): Promise<AppContext> {
  const { createApp, defineJuniorPlugins } = await import("@/app");
  const { context } = await createApp({
    dashboard,
    plugins: defineJuniorPlugins([
      defineJuniorPlugin({
        manifest: {
          name,
          displayName: "Eval OAuth",
          description: "Eval OAuth fixture",
          credentials: {
            type: "oauth-bearer",
            domains: ["example.com"],
            authTokenEnv: "EVAL_OAUTH_ACCESS_TOKEN",
          },
          oauth: {
            clientIdEnv: "EVAL_OAUTH_CLIENT_ID",
            clientSecretEnv: "EVAL_OAUTH_CLIENT_SECRET",
            authorizeEndpoint:
              "https://example.com/junior-eval-oauth/oauth/authorize",
            tokenEndpoint: "https://example.com/junior-eval-oauth/oauth/token",
            scope: "read",
          },
        },
        hooks: {
          resolveOAuthAccount: () => account,
        },
      }),
    ]),
  });
  onTestFinished(() => context.close());
  return context;
}
