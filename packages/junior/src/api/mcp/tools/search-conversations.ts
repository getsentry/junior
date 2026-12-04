import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { readConversationFeed } from "@/api/conversations/list";
import {
  conversationFeedQuerySchema,
  type ConversationFeedItem,
} from "@/api/schema/conversation-feed";
import { conversationKindSchema } from "@/api/schema/conversation-kind";
import { spaceRefSchema } from "@/api/schema/space";
import { mcpConversation, mcpConversationSchema } from "../conversation";
import { mcpToolResult, type McpToolContext } from "../tool-context";

type McpThread = z.output<typeof mcpConversationSchema> & {
  threads?: McpThread[];
};

// The feed nests each root's visible Threads with the root's access, so a
// caller sees only Threads under roots that it can see.
const mcpThreadSchema: z.ZodType<McpThread> = mcpConversationSchema.extend({
  threads: z
    .lazy(() => z.array(mcpThreadSchema))
    .optional()
    .describe("Threads under this one, each with its own `threads`."),
});

function mcpThread(
  app: Pick<AppContext, "config">,
  item: ConversationFeedItem,
): McpThread {
  return {
    ...mcpConversation(app, item),
    ...(item.threads?.length
      ? { threads: item.threads.map((thread) => mcpThread(app, thread)) }
      : undefined),
  };
}

const searchRowSchema = mcpConversationSchema.extend({
  kind: conversationKindSchema.describe(
    "`automation` for an Automation run. `lead` for a Space's root that runs as a Lead. `thread` otherwise.",
  ),
  space: spaceRefSchema
    .optional()
    .describe(
      "The Space that it is in. Missing when it is in no Space, or when you may not read the Space.",
    ),
  threads: z
    .array(mcpThreadSchema)
    .optional()
    .describe(
      "Its visible Threads, newest activity first, each with its own `threads`. Tasks are left out, and a Space's root has none. Set only with `includeThreads`.",
    ),
  omittedThreadCount: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Threads that the size cap left out of `threads`. Set only with `includeThreads`, and only when the cap left some out.",
    ),
});

/** Register `searchConversations`, which searches the Conversations of the user. */
export function registerSearchConversationsTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
  const feedQuery = conversationFeedQuerySchema.shape;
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
        includeThreads: z
          .boolean()
          .optional()
          .describe(
            "True nests the visible Threads of each conversation under it in `threads`.",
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
    async ({ includeThreads, q, status }) => {
      const feed = await readConversationFeed(app, { q, status, viewer: user });
      return mcpToolResult({
        conversations: feed.conversations.map((row) => ({
          ...mcpConversation(app, row),
          kind: row.kind,
          space: row.space ?? undefined,
          ...(includeThreads && row.threads?.length
            ? {
                threads: row.threads.map((thread) => mcpThread(app, thread)),
                omittedThreadCount: row.omittedThreadCount,
              }
            : undefined),
        })),
      });
    },
  );
}
