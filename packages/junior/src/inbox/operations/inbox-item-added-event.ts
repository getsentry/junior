import {
  EventsError,
  type EventResult,
  type EventsExtension,
} from "@modelcontextprotocol/server/ext/events";
import * as z from "zod";
import { reportedEventCheck } from "@/api/mcp/event-check";
import type { McpToolContext } from "@/api/mcp/tool-context";
import { encodePageCursor } from "@/api/page-cursor";
import { inboxItemReaderForUser } from "@/inbox/access";
import { searchInboxItems } from "@/inbox/store";
import { inboxItemPayloads } from "../payload";
import { mcpInboxItem, mcpInboxItemSchema } from "./mcp-inbox-item";

const positionSchema = z
  .object({
    createdAtMs: z.number().int(),
    id: z.string(),
    version: z.literal(1),
  })
  .strict();

const inboxItemAddedSchema = z.object({ item: mcpInboxItemSchema });

type InboxItemAdded = z.output<typeof inboxItemAddedSchema>;

function decodePosition(cursor: string): { createdAt: Date; id: string } {
  let position: z.output<typeof positionSchema>;
  try {
    position = positionSchema.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
  } catch {
    throw new EventsError("invalidParams", "The cursor is not valid.");
  }
  return { createdAt: new Date(position.createdAtMs), id: position.id };
}

function encodePosition(createdAt: Date, id: string): string {
  return encodePageCursor(positionSchema, {
    createdAtMs: createdAt.getTime(),
    id,
    version: 1,
  });
}

async function readAddedItems(
  { app, user }: McpToolContext,
  cursor: string | null,
  maxEvents: number,
): Promise<EventResult<InboxItemAdded>> {
  if (cursor === null) {
    return { events: [], cursor: encodePosition(new Date(), "") };
  }
  const after = decodePosition(cursor);
  const reader = inboxItemReaderForUser(user);
  const items = await searchInboxItems(app.sql.db(), reader, {
    forUserId: user.id,
    statuses: ["open"],
    order: "oldest",
    after,
    limit: maxEvents + 1,
  });
  const page = items.slice(0, maxEvents);
  const last = page.at(-1);
  const payloads = await inboxItemPayloads(app, page, user, reader);
  return {
    events: payloads.map((item) => ({
      eventId: item.id,
      timestamp: item.createdAt,
      data: { item: mcpInboxItem(app, item) },
    })),
    cursor: last ? encodePosition(last.createdAt, last.id) : cursor,
    ...(items.length > page.length ? { hasMore: true } : undefined),
  };
}

export function registerInboxItemAddedEvent(
  events: EventsExtension,
  context: McpToolContext,
): void {
  events.registerEvent("inbox_item.added", {
    description:
      "An open inbox item that waits on you was added: a question or notice for you or for anyone.",
    inputSchema: z.object({}),
    payloadSchema: inboxItemAddedSchema,
    check: (ctx, _args, cursor) =>
      reportedEventCheck(() =>
        readAddedItems(context, cursor, ctx.maxEvents ?? 100),
      ),
  });
}
