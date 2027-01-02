import type { AppContext } from "@/app/context-types";
import {
  EventsError,
  EventsExtension,
  type EventResult,
} from "@modelcontextprotocol/server/ext/events";
import * as z from "zod";
import type { McpScope } from "@/operations/mcp-scopes";
import { logException } from "@/chat/logging";
import { registerInboxItemAddedEvent } from "@/inbox/mcp-events";
import { decodeThreadCursor, encodeThreadCursor } from "@/threads/cursor";
import {
  cutThreadEventPage,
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
} from "@/threads/operations/mcp-thread";
import {
  eventLimit,
  POLL_ONLY,
  reportedEventCheck,
} from "@/operations/mcp-event-check";
import type { McpToolContext } from "@/operations/mcp-tool-context";
import { isThreadParticipant } from "@/threads/access";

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
  { app }: McpToolContext<AppContext>,
  threadId: string,
  events: readonly ThreadReportEvent[],
): Promise<SequencedUpdate[]> {
  if (
    !events.some(
      ({ data }) =>
        data.type === "message" || data.type === "attachments_delivered",
    )
  ) {
    return [];
  }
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
  context: McpToolContext<AppContext>,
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
  const { items, seq, hasMore } = cutThreadEventPage(
    page,
    afterSeq,
    updates,
    maxEvents,
  );
  return {
    events: items.map((update) => ({
      eventId: `${threadId}:${update.seq}`,
      timestamp: update.createdAt,
      data: update.data,
    })),
    cursor: encodeThreadCursor(context.app, { threadId, seq }),
    ...(hasMore ? { hasMore: true } : undefined),
  };
}

async function checkThreadUpdates(
  context: McpToolContext<AppContext>,
  threadId: string,
  cursor: string | null,
  maxEvents: number,
): Promise<EventResult<ThreadUpdate>> {
  const { app, user } = context;
  if (!(await isThreadParticipant(app.sql.db(), user, threadId))) {
    throw new EventsError("forbidden", "You cannot read this thread.");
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
  context: McpToolContext<AppContext>,
): void {
  events.registerEvent("thread.updated", {
    description:
      "A new message in one of your threads, or the end of a Turn in it. The cursor is the same `cursor` that getThread, sendMessage, and createThread return.",
    inputSchema: z.object({ threadId: mcpThreadIdSchema }),
    payloadSchema: threadUpdatedSchema,
    delivery: POLL_ONLY,
    check: (ctx, { threadId }, cursor) =>
      reportedEventCheck(
        () => checkThreadUpdates(context, threadId, cursor, eventLimit(ctx)),
        { "gen_ai.conversation.id": threadId },
      ),
  });
}

export function createMcpEvents(
  context: McpToolContext<AppContext>,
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
  const events = new EventsExtension({
    defaultNextPollMs: 5_000,
    onerror: (error) => logException(error, "mcp.events.failed"),
  });
  for (const register of registrations) register(events, context);
  return events;
}
