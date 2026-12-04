import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import {
  inboxItemReaderForUser,
  inboxItemReaderForUserInConversation,
  itemNeedsUser,
} from "@/chat/inbox-items/access";
import type { InboxItemWaitingPosition } from "@/chat/inbox-items/search-filters";
import { searchInboxItems, type InboxItem } from "@/chat/inbox-items/store";
import { readViewerInboxSnoozes } from "@/chat/inbox-snoozes/store";
import { resolveInboxItemSubjects } from "@/api/inbox-items/resolve-subjects";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import { mcpInboxItem, mcpInboxItemSchema } from "../inbox-item";
import {
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/** The search that a cursor belongs to. */
interface ListFilters {
  conversationId?: string;
  needsViewer?: true;
  query?: string;
}

// The REST Inbox list's cursor form, for the waiting-first order. An item
// that starts or stops waiting on the user while they page can move between
// the two groups; the next read of the first page shows it.
const cursorSchema = z
  .object({
    conversationId: z.string().min(1).optional(),
    createdAtMs: z.number().int(),
    id: z.string().min(1),
    needsUser: z.boolean(),
    needsViewer: z.literal(true).optional(),
    query: z.string().min(1).optional(),
    version: z.literal(1),
  })
  .strict();

function encodeCursor(
  item: InboxItem,
  filters: ListFilters,
  userId: string,
): string {
  return encodePageCursor(cursorSchema, {
    ...filters,
    createdAtMs: item.createdAt.getTime(),
    id: item.id,
    needsUser: itemNeedsUser(item, userId),
    version: 1,
  });
}

/** Decode a cursor of the same search, or return undefined. */
function decodeCursor(
  cursor: string,
  filters: ListFilters,
): InboxItemWaitingPosition | undefined {
  let parsed: z.output<typeof cursorSchema>;
  try {
    parsed = decodePageCursor(cursorSchema, cursor, "Invalid cursor.");
  } catch {
    return undefined;
  }
  if (
    parsed.conversationId !== filters.conversationId ||
    parsed.needsViewer !== filters.needsViewer ||
    parsed.query !== filters.query
  ) {
    return undefined;
  }
  return {
    createdAt: new Date(parsed.createdAtMs),
    id: parsed.id,
    needsUser: parsed.needsUser,
  };
}

/** Register `searchInboxItems`, which searches open Inbox items for the user. */
export function registerSearchInboxItemsTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  server.registerTool(
    "searchInboxItems",
    {
      title: "Search inbox items",
      description:
        "Search the open inbox items that you can see. The items that wait on you come first, then the rest, each newest first. An inbox item is a question or notice that waits for a person.",
      inputSchema: {
        q: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe("Words to find in the title or body."),
        conversationId: z
          .string()
          .min(1)
          .optional()
          .describe("Return only the items linked to this conversation."),
        needsViewer: z
          .boolean()
          .optional()
          .describe("True returns only the items that wait on you."),
        cursor: z
          .string()
          .min(1)
          .max(1_000)
          .optional()
          .describe(
            "`nextCursor` from an earlier call with the same search. Returns the next page.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of items."),
      },
      outputSchema: {
        items: z.array(mcpInboxItemSchema),
        nextCursor: z
          .string()
          .optional()
          .describe("Set when more items match."),
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ conversationId, cursor, limit, needsViewer, q }) => {
      const filters: ListFilters = {
        ...(conversationId ? { conversationId } : undefined),
        ...(needsViewer ? { needsViewer: true } : undefined),
        ...(q ? { query: q } : undefined),
      };
      const after = cursor ? decodeCursor(cursor, filters) : undefined;
      if (cursor && !after) {
        return mcpToolError(
          "The cursor is not from this search. Omit `cursor` to read the first page.",
        );
      }
      // Read one more item than the limit to learn whether more match.
      const items = await searchInboxItems(
        app.sql.db(),
        conversationId
          ? await inboxItemReaderForUserInConversation(
              app,
              user,
              conversationId,
            )
          : inboxItemReaderForUser(user),
        {
          ...(conversationId ? { conversationId } : undefined),
          // Together these equal the Inbox badge (`inboxItemNeedsUserNow`).
          ...(needsViewer
            ? { awakeForUserId: user.id, needsUserId: user.id }
            : undefined),
          limit: limit + 1,
          order: { needsUserId: user.id },
          ...(after ? { afterWaiting: after } : undefined),
          ...(q ? { query: q } : undefined),
          statuses: ["open"],
        },
      );
      const page = items.slice(0, limit);
      const last = page.at(-1);
      const [cards, { snoozed }] = await Promise.all([
        resolveInboxItemSubjects(app, user, page),
        readViewerInboxSnoozes(app.sql.db(), {
          inboxItemIds: page.map((item) => item.id),
          userId: user.id,
        }),
      ]);
      return mcpToolResult({
        items: page.map((item) =>
          mcpInboxItem(app, item, user.id, cards, snoozed),
        ),
        ...(items.length > limit && last
          ? { nextCursor: encodeCursor(last, filters, user.id) }
          : undefined),
      });
    },
  );
}
