import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { readThreadFeed } from "@/threads/list";
import { threadFeedQuerySchema } from "@/threads/schema/feed";
import { threadKindSchema } from "@/threads/schema/kind";
import { spaceRefSchema } from "@/spaces/schema/space";
import { mcpThread, mcpThreadSchema } from "../thread";
import { mcpToolResult, type McpToolContext } from "../tool-context";

const searchRowSchema = mcpThreadSchema.extend({
  kind: threadKindSchema.describe(
    "`automation` for an Automation run. `lead` for a Space's root that runs as a Lead. `thread` otherwise.",
  ),
  space: spaceRefSchema
    .optional()
    .describe(
      "The Space that it is in. Missing when it is in no Space, or when you may not read the Space.",
    ),
});

/** Register `searchThreads`, which searches the Conversations of the user. */
export function registerSearchThreadsTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
  const feedQuery = threadFeedQuerySchema.shape;
  server.registerTool(
    "searchConversations",
    {
      title: "Search conversations",
      description:
        "Search your conversations and return up to 50, newest activity first. Only conversations that you started or take part in match. A text search also finds the root conversation of each Space that you are a member of, whose title is the Space's name.",
      inputSchema: {
        q: feedQuery.q.describe(
          "Text to search for in titles, summaries, and Annotation labels and titles.",
        ),
        status: feedQuery.status.describe(
          "Return conversations that are not archived (default) or that are archived. A search ignores this filter.",
        ),
      },
      // The SDK checks `structuredContent` against this schema.
      outputSchema: { conversations: z.array(searchRowSchema) },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ q, status }) => {
      const feed = await readThreadFeed(app, { q, status, viewer: user });
      return mcpToolResult({
        conversations: feed.conversations.map((row) => ({
          ...mcpThread(app, row),
          kind: row.kind,
          space: row.space ?? undefined,
        })),
      });
    },
  );
}
