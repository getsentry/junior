/**
 * Notion plugin runtime boundary.
 *
 * Junior reads and writes Notion through Notion's hosted MCP server with
 * each person's own MCP login, or the optional service account. Link cards
 * read a page with only the viewer's own login, so Notion decides who sees
 * each card.
 */
import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { notionCovers } from "./links/covers.js";
import { notionPageLinks } from "./links/pages.js";

const readTools = [
  "notion-search",
  "notion-fetch",
  "notion-query-data-sources",
  "notion-get-comments",
  "notion-get-teams",
  // Page creates and updates can finish in the background.
  "notion-get-async-task",
];

const serviceAccountWriteTools = [
  "notion-create-pages",
  "notion-update-page",
  "notion-create-comment",
];

/** Register Junior's Notion plugin. */
export function notionPlugin(): PluginRegistration {
  return defineJuniorPlugin({
    packageName: "@sentry/junior-notion",
    images: notionCovers,
    objectLinks: [notionPageLinks],
    manifest: {
      name: "notion",
      displayName: "Notion",
      description: "Notion page search, fetch, and limited write workflows",
      mcp: {
        transport: "http",
        url: "https://mcp.notion.com/mcp",
        allowedTools: [
          ...readTools,
          ...serviceAccountWriteTools,
          "notion-move-pages",
        ],
        // Page link cards and covers read the page as the viewer.
        viewerTools: ["notion-fetch"],
        guardian: { skipReview: readTools },
      },
      // Optional shared account. It has no effect until an admin connects
      // it on the dashboard Admin page. It can write so scheduled
      // automations work without a person's Notion login. Moves stay
      // per-user because they change who can see the moved pages.
      accounts: {
        serviceAccount: {
          tools: [...readTools, ...serviceAccountWriteTools],
        },
      },
    },
  });
}
