import type { AppContext } from "@/app/context-types";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { readThreadFeed } from "@/threads/list";
import { threadFeedQuerySchema } from "@/threads/schema/feed";
import { threadKindSchema } from "@/threads/schema/kind";
import { spaceRefSchema } from "@/threads/schema/space-ref";
import { mcpThread, mcpThreadSchema } from "@/threads/operations/mcp-thread";
import {
  mcpToolResult,
  type McpToolContext,
} from "@/operations/mcp-tool-context";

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

export function registerSearchThreadsTool(
  server: McpServer,
  { app, user }: McpToolContext<AppContext>,
): void {
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
  const feedQuery = threadFeedQuerySchema.shape;
  server.registerTool(
    "searchThreads",
    {
      title: "Search threads",
      description:
        "Search your threads and return up to 50, newest activity first. Only threads that you started or take part in match. A text search also finds the root thread of each Space that you are a member of, whose title is the Space's name.",
      inputSchema: z.object({
        q: feedQuery.q.describe(
          "Text to search for in titles, summaries, and Annotation labels and titles.",
        ),
        status: feedQuery.status.describe(
          "Return threads that are not archived (default) or that are archived. A search ignores this filter.",
        ),
      }),
      outputSchema: z.object({ threads: z.array(searchRowSchema) }),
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
        threads: feed.threads.map((row) => ({
          ...mcpThread(app, row),
          kind: row.kind,
          space: row.space ?? undefined,
        })),
      });
    },
  );
}
