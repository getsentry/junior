import * as z from "zod";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";

/**
 * The eval OAuth plugin, whose read-only `issues` tool needs the person to
 * sign in. Its endpoints match the shared eval-oauth MSW handlers.
 */
export const evalOAuthPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-oauth",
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
    resolveOAuthAccount: () => ({ id: "eval-account-1" }),
    tools: () => ({
      issues: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
          readOnlyHint: true,
        },
        outputSchema: pluginToolOutputSchema,
        description: "List the issues.",
        inputSchema: z.object({}),
        execute: async (_input, _options, ctx) => {
          const response = await ctx.egress.fetch({
            operation: "list",
            provider: "eval-oauth",
            request: new Request("https://example.com/api/issues"),
          });
          return { status: response.status };
        },
      }),
    }),
  },
});
