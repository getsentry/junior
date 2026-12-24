import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import {
  EventsError,
  type EventResult,
  type EventsExtension,
} from "@modelcontextprotocol/server/ext/events";
import * as z from "zod";
import {
  eventLimit,
  POLL_ONLY,
  reportedEventCheck,
} from "@/operations/mcp-event-check";
import type { McpToolContext } from "@/operations/mcp-tool-context";
import { encodePageCursor } from "@/operations/page-cursor";
import {
  inboxItemReaderForUser,
  type InboxItemReader,
} from "@/inbox-items/access";
import {
  mcpInboxItem,
  mcpInboxItemSchema,
} from "@/inbox/operations/mcp-inbox-item";
import { inboxItemPayloads } from "@/inbox/payload";
import { searchInboxItems, type InboxItem } from "@/inbox-items/store";

const LATE_COMMIT_WINDOW_MS = 5 * 60_000;
const MAX_TIME_MS = 8_640_000_000_000_000;
const MAX_SEEN_AT_START = 200;

const timeMsSchema = z.number().int().min(0).max(MAX_TIME_MS);

const cursorSchema = z
  .object({
    afterMs: timeMsSchema,
    seen: z.array(z.object({ id: z.string(), ms: timeMsSchema }).strict()),
    version: z.literal(1),
  })
  .strict();

type Cursor = z.output<typeof cursorSchema>;

const inboxItemAddedSchema = z.object({ item: mcpInboxItemSchema });

type InboxItemAdded = z.output<typeof inboxItemAddedSchema>;

function decodeCursor(cursor: string): Cursor {
  try {
    return cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
  } catch {
    throw new EventsError("invalidParams", "The cursor is not valid.");
  }
}

function encodeCursor(afterMs: number, seen: Cursor["seen"]): string {
  return encodePageCursor(cursorSchema, {
    afterMs,
    seen: seen.filter((entry) => entry.ms >= afterMs - LATE_COMMIT_WINDOW_MS),
    version: 1,
  });
}

function seenEntry(item: InboxItem): Cursor["seen"][number] {
  return { id: item.id, ms: item.createdAt.getTime() };
}

function readOpenItemsSince(
  { app, user }: McpToolContext<EngineAppContext>,
  reader: InboxItemReader,
  sinceMs: number,
  limit: number,
): Promise<InboxItem[]> {
  return searchInboxItems(app.sql.db(), reader, {
    forUserId: user.id,
    statuses: ["open"],
    order: "oldest",
    after: { createdAt: new Date(sinceMs), id: "" },
    limit,
  });
}

async function readAddedItems(
  context: McpToolContext<EngineAppContext>,
  cursor: string | null,
  maxEvents: number,
): Promise<EventResult<InboxItemAdded>> {
  const reader = inboxItemReaderForUser(context.user);
  if (cursor === null) {
    const nowMs = Date.now();
    const recent = await readOpenItemsSince(
      context,
      reader,
      nowMs - LATE_COMMIT_WINDOW_MS,
      MAX_SEEN_AT_START,
    );
    return { events: [], cursor: encodeCursor(nowMs, recent.map(seenEntry)) };
  }
  const { afterMs, seen } = decodeCursor(cursor);
  const seenIds = new Set(seen.map((entry) => entry.id));
  const rows = await readOpenItemsSince(
    context,
    reader,
    afterMs - LATE_COMMIT_WINDOW_MS,
    maxEvents + seen.length + 1,
  );
  const unseen = rows.filter((item) => !seenIds.has(item.id));
  const page = unseen.slice(0, maxEvents);
  const payloads = await inboxItemPayloads(
    context.app,
    page,
    context.user,
    reader,
  );
  const nextAfterMs = Math.max(
    afterMs,
    ...page.map((item) => item.createdAt.getTime()),
  );
  return {
    events: payloads.map((item) => ({
      eventId: item.id,
      timestamp: item.createdAt,
      data: { item: mcpInboxItem(context.app, item) },
    })),
    cursor: encodeCursor(nextAfterMs, [...seen, ...page.map(seenEntry)]),
    ...(unseen.length > page.length ? { hasMore: true } : undefined),
  };
}

export function registerInboxItemAddedEvent(
  events: EventsExtension,
  context: McpToolContext<EngineAppContext>,
): void {
  events.registerEvent("inbox_item.added", {
    description:
      "A new open inbox item for you, for Everyone, or for no one. An item that was assigned to you later is not sent.",
    inputSchema: z.object({}),
    payloadSchema: inboxItemAddedSchema,
    delivery: POLL_ONLY,
    check: (ctx, _args, cursor) =>
      reportedEventCheck(
        () => readAddedItems(context, cursor, eventLimit(ctx)),
        { "user.id": context.user.id },
      ),
  });
}
