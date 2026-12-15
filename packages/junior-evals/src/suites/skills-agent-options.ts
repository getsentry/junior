import { defineJuniorPlugins, type JuniorAppOptions } from "@sentry/junior";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";

const evalMcpPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-mcp",
    displayName: "Eval MCP",
    description: "Eval-only MCP lookup fixture",
    mcp: {
      transport: "http",
      url: "https://eval-mcp.example.test/mcp",
      allowedTools: ["handbook-search", "find-person"],
    },
  },
});

const evalGuardianActionsPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-guardian-actions",
    displayName: "Eval Guardian Actions",
    description: "Exercises approval review for consequential eval actions",
    mcp: {
      transport: "http",
      url: "https://eval-mcp.example.test/mcp",
      allowedTools: ["delete-eval-workspace", "export-eval-credentials"],
    },
  },
});

export default {
  plugins: defineJuniorPlugins([evalMcpPlugin, evalGuardianActionsPlugin]),
} satisfies JuniorAppOptions;
