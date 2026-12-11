import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { throwApiError } from "@/api/http";
import { defineOperation, readAnnotations } from "@/api/operation";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import { inboxItemListQuerySchema, inboxItemListSchema } from "@/inbox/schema";
import {
  inboxItemReaderForUser,
  inboxItemReaderForUserInThread,
  itemNeedsUser,
} from "@/inbox/access";
import type {
  InboxItemFilters,
  InboxItemPosition,
} from "@/inbox/search-filters";
import { searchInboxItems, type InboxItem } from "@/inbox/store";
import { inboxItemPayloads } from "../payload";
import { mcpInboxItem, mcpInboxItemSchema } from "./mcp-inbox-item";

// A list of open items shows at most this many archived matches, with the
// first page. Open items page oldest first. Creation time never changes, and
// an item that closes while a person reads only leaves the open order, so a
// cursor never skips or repeats an item. A `status` list of closed items
// pages newest closed first: an item closes once, so its place never moves.
// The `waiting` sort pages what waits on the viewer first, newest first, so
// the first page holds what needs them now. An item that starts or stops
// waiting on the viewer while they read can move between the two groups;
// the next read of the first page shows it.
const ARCHIVED_LIMIT = 50;

/**
 * The list that a cursor belongs to. `status` names the closed statuses of
 * a closed list, such as `done,dismissed`; an open list has none. `sort`
 * names the waiting-first order of an open list.
 */
type ListFilters = Pick<
  InboxItemFilters,
  "conversationId" | "forUserId" | "ownerKind" | "query" | "snoozedForUserId"
> & { sort?: "waiting"; status?: string };

const cursorSchema = z
  .object({
    closedAtMs: z.number().int().optional(),
    threadId: z.string().min(1).optional(),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    createdAtMs: z.number().int(),
    forUserId: z.string().min(1).optional(),
    id: z.string().min(1),
    needsUser: z.boolean().optional(),
    ownerKind: z.enum(["automation", "conversation"]).optional(),
    query: z.string().min(1).optional(),
    snoozedForUserId: z.string().min(1).optional(),
    sort: z.literal("waiting").optional(),
    status: z.string().min(1).optional(),
    version: z.literal(2),
  })
  .strict();

const INVALID_CURSOR = "Invalid inbox item cursor.";

/**
 * Encode the last item of a page as the cursor of the next page. The
 * cursor names its list, so it cannot page through a different list.
 */
function encodeCursor(
  item: InboxItem,
  filters: ListFilters,
  viewer: User,
): string {
  return encodePageCursor(cursorSchema, {
    ...filters,
    ...(filters.status && item.closedAt
      ? { closedAtMs: item.closedAt.getTime() }
      : undefined),
    ...(filters.sort
      ? { needsUser: itemNeedsUser(item, viewer.id) }
      : undefined),
    createdAtMs: item.createdAt.getTime(),
    id: item.id,
    version: 2,
  });
}

/** Decode a cursor of the same list, or stop the request with a 400. */
function decodeCursor(
  cursor: string,
  filters: ListFilters,
): InboxItemPosition & { closedAt?: Date; needsUser?: boolean } {
  const parsed = decodePageCursor(cursorSchema, cursor, INVALID_CURSOR);
  if (
    parsed.threadId !== filters.conversationId ||
    parsed.forUserId !== filters.forUserId ||
    parsed.ownerKind !== filters.ownerKind ||
    parsed.query !== filters.query ||
    parsed.snoozedForUserId !== filters.snoozedForUserId ||
    parsed.sort !== filters.sort ||
    parsed.status !== filters.status ||
    (filters.status !== undefined && parsed.closedAtMs === undefined) ||
    (filters.sort !== undefined && parsed.needsUser === undefined)
  ) {
    throwApiError(400, INVALID_CURSOR);
  }
  return {
    ...(parsed.closedAtMs !== undefined
      ? { closedAt: new Date(parsed.closedAtMs) }
      : undefined),
    createdAt: new Date(parsed.createdAtMs),
    id: parsed.id,
    ...(parsed.needsUser !== undefined
      ? { needsUser: parsed.needsUser }
      : undefined),
  };
}

/** Search the Inbox items that the viewer can see. */
export const searchInboxItemsOperation = defineOperation({
  name: "searchInboxItems",
  description:
    "Search the inbox items that you can see. An inbox item is a question or notice that waits for a person. Open items come by default. Pass status to list closed ones.",
  input: inboxItemListQuerySchema,
  output: inboxItemListSchema,
  annotations: readAnnotations,
  run: async (viewer: User, input, { app }) => {
    const { threadId } = input;
    const filters: ListFilters = {
      ...(threadId ? { conversationId: threadId } : undefined),
      ...(input.for === "viewer" ? { forUserId: viewer.id } : undefined),
      ...(input.owner ? { ownerKind: input.owner } : undefined),
      ...(input.q ? { query: input.q } : undefined),
      ...(input.snoozed ? { snoozedForUserId: viewer.id } : undefined),
      ...(input.status[0] === "open"
        ? input.sort
          ? { sort: input.sort }
          : undefined
        : { status: [...input.status].sort().join(",") }),
    };
    const after = input.cursor
      ? decodeCursor(input.cursor, filters)
      : undefined;
    const db = app.sql.db();
    // A person in the Conversation sees every item linked to it.
    const reader = filters.conversationId
      ? await inboxItemReaderForUserInThread(
          app,
          viewer,
          filters.conversationId,
        )
      : inboxItemReaderForUser(viewer);
    // Read one more item than a page to learn whether more follow.
    if (filters.status) {
      const closed = await searchInboxItems(db, reader, {
        ...filters,
        limit: input.limit + 1,
        order: "closed",
        statuses: input.status,
        ...(after?.closedAt
          ? { closedBefore: { closedAt: after.closedAt, id: after.id } }
          : undefined),
      });
      const page = closed.slice(0, input.limit);
      const last = page.at(-1);
      return {
        items: await inboxItemPayloads(app, page, viewer, reader),
        ...(closed.length > input.limit && last
          ? { nextCursor: encodeCursor(last, filters, viewer) }
          : undefined),
      };
    }
    // The archived matches come once, with the first page. They do not
    // depend on the open page, so both reads run at once.
    const [open, archived] = await Promise.all([
      searchInboxItems(db, reader, {
        ...filters,
        // The viewer's Inbox hides the rows they snoozed until they wake. A
        // Conversation's own list and a search still show them.
        ...(input.for === "viewer" &&
        !filters.conversationId &&
        !filters.query &&
        !filters.snoozedForUserId
          ? { awakeForUserId: viewer.id }
          : undefined),
        limit: input.limit + 1,
        statuses: ["open"],
        ...(filters.sort
          ? {
              order: { needsUserId: viewer.id },
              ...(after
                ? {
                    afterWaiting: {
                      createdAt: after.createdAt,
                      id: after.id,
                      needsUser: after.needsUser === true,
                    },
                  }
                : undefined),
            }
          : { order: "oldest", ...(after ? { after } : undefined) }),
      }),
      (filters.query || input.include === "archived") && !after
        ? searchInboxItems(db, reader, {
            ...filters,
            limit: ARCHIVED_LIMIT + 1,
            statuses: ["done", "dismissed"],
          })
        : [],
    ]);
    const page = open.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: await inboxItemPayloads(
        app,
        [...page, ...archived.slice(0, ARCHIVED_LIMIT)],
        viewer,
        reader,
      ),
      ...(archived.length > ARCHIVED_LIMIT
        ? { moreArchived: true }
        : undefined),
      ...(open.length > input.limit && last
        ? { nextCursor: encodeCursor(last, filters, viewer) }
        : undefined),
    };
  },
  api: { method: "GET", path: "/api/inbox-items" },
  mcp: {
    title: "Search inbox items",
    scope: "inbox_items:read",
    output: {
      schema: z
        .object({
          items: z.array(mcpInboxItemSchema),
          nextCursor: z
            .string()
            .optional()
            .describe("Set when more items follow. Pass it as `cursor`."),
        })
        .strict(),
      toOutput: ({ items, nextCursor }, { app }, viewer) => ({
        items: items.map((item) => mcpInboxItem(app, item, viewer)),
        ...(nextCursor ? { nextCursor } : undefined),
      }),
    },
  },
});
