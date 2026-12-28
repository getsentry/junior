import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { reply, slackMention, type HistoryItem } from "./inputs";

export const evalDocsPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-docs",
    displayName: "Docs",
    description: "Search and read team docs pages, and update pages.",
    mcp: {
      transport: "http",
      url: "https://eval-mcp.example.test/mcp",
      allowedTools: ["search-docs", "fetch-doc", "update-doc"],
    },
  },
});

const notFound = {
  error: JSON.stringify({
    status: 404,
    code: "object_not_found",
    message: "Could not find page with ID: pg_7f3a9c.",
  }),
};

export function failedDocReadHistory(): HistoryItem[] {
  return [
    slackMention(
      "can you pull up our onboarding checklist doc and list the steps?",
    ),
    reply(
      'I found "Onboarding checklist" (pg_7f3a9c) in the docs search, but reading the page failed two times with `404 object_not_found`. That error does not tell a wrong page id apart from a page that this connection cannot read, so I cannot confirm the cause yet.',
      {
        toolHistory: [
          {
            name: "executeTool",
            arguments: {
              tool_name: "mcp__eval-docs__search-docs",
              arguments: { query: "onboarding checklist" },
            },
            result: {
              results: [{ id: "pg_7f3a9c", title: "Onboarding checklist" }],
            },
          },
          {
            name: "executeTool",
            arguments: {
              tool_name: "mcp__eval-docs__fetch-doc",
              arguments: { id: "pg_7f3a9c" },
            },
            result: notFound,
          },
          {
            name: "executeTool",
            arguments: {
              tool_name: "mcp__eval-docs__fetch-doc",
              arguments: { id: "pg_7f3a9c" },
            },
            result: notFound,
          },
        ],
      },
    ),
  ];
}
