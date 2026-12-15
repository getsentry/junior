/**
 * Hex plugin runtime boundary.
 *
 * Junior reads Hex through Hex's hosted MCP server with each person's own
 * MCP login. `runQuery` starts or continues a thread and waits for Hex's
 * agent in code. `getThread` reads an existing thread once.
 */
import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { hexGetThreadTool } from "./tools/get-thread.js";
import { hexRunQueryTool } from "./tools/run-query.js";

// Hex MCP tools known to have no effect. Their calls skip Guardian review.
const readTools = [
  "search_projects",
  "get_me",
  "get_project",
  "list_cells",
  "get_cell",
  "get_cell_image",
  "get_cell_output",
  "get_run",
  "list_data_connections",
];

/** Register Junior's Hex plugin. */
export function hexPlugin(): PluginRegistration {
  return defineJuniorPlugin({
    packageName: "@sentry/junior-hex",
    manifest: {
      name: "hex",
      displayName: "Hex",
      description:
        "Hex analytics platform — run data warehouse queries and read Hex projects",
      envVars: {
        HEX_MCP_URL: { default: "https://app.hex.tech/mcp" },
      },
      mcp: {
        transport: "http",
        url: "${HEX_MCP_URL}",
        // Read-only on purpose: Hex's editing tools change live project
        // drafts.
        allowedTools: readTools,
        // `runQuery` and `getThread` own threads.
        wrappedTools: ["create_thread", "get_thread", "continue_thread"],
        guardian: { skipReview: readTools },
      },
    },
    hooks: {
      tools() {
        return { getThread: hexGetThreadTool, runQuery: hexRunQueryTool };
      },
    },
  });
}
