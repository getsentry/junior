import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { notionCovers } from "./links/covers.js";
import { notionPageLinks } from "./links/pages.js";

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
        viewerTools: ["notion-fetch"],
        guardian: { audience: "internal", skipReview: readTools },
      },
      accounts: {
        serviceAccount: {
          tools: [...readTools, ...serviceAccountWriteTools],
        },
      },
    },
  });
}
