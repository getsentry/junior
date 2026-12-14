/**
 * Notion plugin runtime boundary.
 *
 * Junior reads and writes Notion through Notion's hosted MCP server with
 * each person's own MCP login, or the optional service account. Every tool
 * that the server lists is exposed. Link cards read a page with only the
 * viewer's own login, so Notion decides who sees each card.
 */
import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { notionCovers } from "./links/covers.js";
import { notionPageLinks } from "./links/pages.js";

// Notion MCP tools known to have no effect. Their calls skip Guardian
// review; every other tool, including new ones Notion adds, is reviewed.
const readTools = [
  "notion-search",
  "notion-fetch",
  "notion-connector-search",
  "notion-query-data-sources",
  "notion-query-multiple-data-sources",
  "notion-query-meeting-notes",
  "notion-get-comments",
  "notion-get-suggested-edit",
  "notion-get-version-changes",
  "notion-view-version",
  "notion-get-teams",
  "notion-get-users",
  "notion-get-groups",
  "notion-get-self",
  "notion-get-tool-access",
  "notion-get-async-task",
  "notion-list-private-pages",
  "notion-list-shared-pages",
  "notion-list-favorite-pages",
  "notion-list-recent-pages",
  "notion-list-page-backlinks",
  "notion-get-file-download-urls",
  "notion-get-file-content",
  "notion-download-attachment",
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
        // Page link cards and covers read the page as the viewer.
        viewerTools: ["notion-fetch"],
        // Notion pages are read by workspace members. A page shared to the
        // web is public, but the plugin does not read each page's sharing,
        // so Guardian treats every page as internal.
        guardian: { audience: "internal", skipReview: readTools },
      },
      // Optional shared account. It has no effect until an admin connects
      // it on the dashboard Admin page. It can read and make page writes
      // so scheduled automations work without a person's Notion login.
      // Every other tool, such as moves, deletes, and restores, stays
      // per-user.
      accounts: {
        serviceAccount: {
          tools: [...readTools, ...serviceAccountWriteTools],
        },
      },
    },
  });
}
