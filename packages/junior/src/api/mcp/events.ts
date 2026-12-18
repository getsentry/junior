import {
  EventsError,
  EventsExtension,
  type EventResult,
} from "@modelcontextprotocol/server/ext/events";
import * as z from "zod";
import type { McpScope } from "@/api/oauth/scopes";
import { registerInboxItemAddedEvent } from "@/inbox/operations/inbox-item-added-event";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import {
  readThreadEventPageAfter,
  readThreadLastEventSeq,
} from "@/threads/event-page";
import { readThreadAuthors } from "@/threads/participants";
import type { ThreadReportEvent } from "@/threads/schema/thread";
import {
  mcpMessages,
  mcpThreadIdSchema,
  mcpToolMessages,
  mcpToolMessageSchema,
  withMcpReactions,
} from "./thread";
import { reportedEventCheck } from "./event-check";
import { isThreadParticipant, type McpToolContext } from "./tool-context";

const EVENT_SCAN_LIMIT = 200;

const turnOutcomeSchema = z.enum([
  "succeeded",
  "no_reply",
  "blocked",
  "failed",
]);

const threadUpdatedSchema = z.object({
  threadId: z.string(),
  message: mcpToolMessageSchema
    .optional()
    .describe("A new user or assistant message. Set when `turnEnded` is not."),
  turnEnded: z
    .object({ turnId: z.string(), outcome: turnOutcomeSchema })
    .optional()
    .describe(
      "A Turn ended. `blocked` means it waits on a person. Set when `message` is not.",
    ),
});

type ThreadUpdate = z.output<typeof threadUpdatedSchema>;

type SequencedUpdate = { seq: number; createdAt: string; data: ThreadUpdate };

function turnEndedUpdates(
  threadId: string,
  events: readonly ThreadReportEvent[],
): SequencedUpdate[] {
  return events.flatMap(({ createdAt, data, seq }) =>
    data.type === "turn_lifecycle" && data.state !== "started"
      ? [
          {
            seq,
            createdAt,
            data: {
              threadId,
              turnEnded: { turnId: data.turnId, outcome: data.state },
            },
          },
        ]
      : [],
  );
}

async function messageUpdates(
  { app }: McpToolContext,
  threadId: string,
  events: readonly ThreadReportEvent[],
): Promise<SequencedUpdate[]> {
  if (!events.some((event) => event.data.type === "message")) return [];
  const { authors } = await readThreadAuthors(app.sql.db(), threadId);
  const messages = await withMcpReactions(
    app.sql.db(),
    threadId,
    mcpMessages(events, authors),
  );
  return mcpToolMessages(messages).map((message) => ({
    seq: message.seq,
    createdAt: message.createdAt,
    data: { threadId, message },
  }));
}

async function readThreadUpdates(
  context: McpToolContext,
  threadId: string,
  afterSeq: number,
  maxEvents: number,
): Promise<EventResult<ThreadUpdate>> {
  const page = await readThreadEventPageAfter(context.app, {
    afterSeq,
    canExposePayload: true,
    threadId,
    limit: EVENT_SCAN_LIMIT,
  });
  const updates = [
    ...turnEndedUpdates(threadId, page.events),
    ...(await messageUpdates(context, threadId, page.events)),
  ].sort((left, right) => left.seq - right.seq);
  const sent = updates.slice(0, maxEvents);
  const cut = updates.length > sent.length;
  const seq = cut ? sent.at(-1)!.seq : (page.events.at(-1)?.seq ?? afterSeq);
  return {
    events: sent.map((update) => ({
      eventId: `${threadId}:${update.seq}`,
      timestamp: update.createdAt,
      data: update.data,
    })),
    cursor: encodeThreadCursor(context.app, { threadId, seq }),
    ...(cut || page.nextSeq !== undefined ? { hasMore: true } : undefined),
  };
}

async function checkThreadUpdates(
  context: McpToolContext,
  threadId: string,
  cursor: string | null,
  maxEvents: number,
): Promise<EventResult<ThreadUpdate>> {
  const { app, user } = context;
  if (!(await isThreadParticipant(app.sql.db(), user, threadId))) {
    throw new EventsError("notFound", "Thread not found.");
  }
  if (cursor === null) {
    const seq = await readThreadLastEventSeq(app.sql, threadId);
    return { events: [], cursor: encodeThreadCursor(app, { threadId, seq }) };
  }
  const afterSeq = decodeThreadCursor(app, { threadId, cursor })?.seq;
  if (afterSeq === undefined) {
    throw new EventsError("invalidParams", "The cursor is not valid.");
  }
  return readThreadUpdates(context, threadId, afterSeq, maxEvents);
}

function registerThreadUpdatedEvent(
  events: EventsExtension,
  context: McpToolContext,
): void {
  events.registerEvent("thread.updated", {
    description:
      "A new message in one of your threads, or the end of a Turn in it. The cursor is the same `cursor` that getThread, sendMessage, and createThread return.",
    inputSchema: z.object({ threadId: mcpThreadIdSchema }),
    payloadSchema: threadUpdatedSchema,
    check: (ctx, { threadId }, cursor) =>
      reportedEventCheck(
        () =>
          checkThreadUpdates(
            context,
            threadId,
            cursor,
            ctx.maxEvents ?? EVENT_SCAN_LIMIT,
          ),
        { "gen_ai.conversation.id": threadId },
      ),
  });
}

export function createMcpEvents(
  context: McpToolContext,
  scopes: readonly McpScope[],
): EventsExtension | undefined {
  const registrations = [
    ...(scopes.includes("conversations:read")
      ? [registerThreadUpdatedEvent]
      : []),
    ...(scopes.includes("inbox_items:read")
      ? [registerInboxItemAddedEvent]
      : []),
  ];
  if (registrations.length === 0) return undefined;
  const events = new EventsExtension({ defaultNextPollMs: 5_000 });
  for (const register of registrations) register(events, context);
  return events;
}
