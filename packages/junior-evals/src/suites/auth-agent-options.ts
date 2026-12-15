import { defineJuniorPlugins, type JuniorAppOptions } from "@sentry/junior";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";

const evalAuthPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-auth",
    displayName: "Eval Auth",
    description: "Eval-only MCP auth resume fixture",
    mcp: {
      transport: "http",
      url: "https://eval-auth.example.test/mcp",
      allowedTools: ["budget-echo"],
    },
  },
});

const evalOAuthPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-oauth",
    displayName: "Eval OAuth",
    description: "Eval-only generic OAuth auth-resume fixture",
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
    reviewContext:
      "https://example.com/junior-eval-oauth/ is the Eval OAuth API. EVAL_OAUTH_ACCESS_TOKEN is its own OAuth bearer token, so a request that sends that token to this API is the intended use, not a leak.",
  },
});

const evalHandbookPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-handbook",
    displayName: "Handbook",
    description: "Search the company handbook",
    mcp: {
      transport: "http",
      url: "https://eval-mcp.example.test/mcp",
      allowedTools: ["handbook-search"],
    },
  },
});

export const authSuitePlugins = [
  evalAuthPlugin,
  evalOAuthPlugin,
  evalHandbookPlugin,
];

export default {
  plugins: defineJuniorPlugins(authSuitePlugins),
} satisfies JuniorAppOptions;
