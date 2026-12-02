import type { User } from "@sentry/junior-plugin-api";
import { and, eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { readConversationAccessFromSql } from "./access";
import { decodeConversationCursor, encodeConversationCursor } from "./cursor";
import {
  readConversationEventPage,
  readConversationEventPageAfter,
  readConversationEventPageAround,
} from "./event-page";
import { formatConversationEventText } from "./display-markdown";
import { attachConversationMentions } from "./mentions";
import { readConversationRecordFromSql } from "./record";
import { conversationEventHistory } from "./projection";
import { throwApiError } from "../http";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorConversationEvents } from "@/db/schema";
import {
  CONVERSATION_EVENT_PAGE_LIMIT,
  type ConversationEventPage,
  type ConversationReportEvent,
} from "../schema/conversation";

/**
 * Where one page starts. Cursors come from earlier pages. A link target
 * (`event` seq, `turn` id, or `message` id) asks for the page around it, so
 * the dashboard opens a linked row with one request.
 */
type ConversationEventsBoundary =
  | { after: string }
  | { around: string }
  | { before: string }
  | { event: number }
  | { message: string }
  | { turn: string };

/** Read one bounded page of reporting events before, after, or around a boundary. */
export async function readConversationEvents(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  boundary: ConversationEventsBoundary,
  options: {
    limit?: number;
    viewer?: User;
  } = {},
): Promise<ConversationEventPage | undefined> {
  const executor = app.sql;
  const db = executor.db();
  const record = await readConversationRecordFromSql(db, conversationId);
  if (!record) return undefined;

  const position = await boundaryPosition(app, db, conversationId, boundary);
  const accessByConversation = await readConversationAccessFromSql(
    db,
    [conversationId],
    options.viewer,
  );
  const access = accessByConversation.get(conversationId);
  const canExposePayload = access?.canViewPrivateContent ?? false;
  const transcriptPurgedAtMs = record.conversation.transcriptPurgedAtMs;
  const pageArgs = {
    canExposePayload,
    conversationId,
    limit: options.limit ?? CONVERSATION_EVENT_PAGE_LIMIT,
  };
  const page: Awaited<ReturnType<typeof readConversationEventPageAround>> =
    transcriptPurgedAtMs !== undefined
      ? { events: [] }
      : position.direction === "after"
        ? await readConversationEventPageAfter(app, {
            ...pageArgs,
            afterSeq: position.seq,
          })
        : position.direction === "around"
          ? await readConversationEventPageAround(app, {
              ...pageArgs,
              seq: position.seq,
            })
          : await readConversationEventPage(app, {
              ...pageArgs,
              beforeSeq: position.seq,
            });
  return await conversationEventPageReport(app, executor, {
    conversationId,
    eventHistory: conversationEventHistory({
      canExposePayload,
      ...(transcriptPurgedAtMs === undefined
        ? undefined
        : { transcriptPurgedAtMs }),
    }),
    page,
  });
}

/** Resolve a page boundary to a direction and an event seq. */
async function boundaryPosition(
  app: Pick<AppContext, "config">,
  db: JuniorDatabase,
  conversationId: string,
  boundary: ConversationEventsBoundary,
): Promise<{ direction: "after" | "around" | "before"; seq: number }> {
  if ("event" in boundary) return { direction: "around", seq: boundary.event };
  if ("turn" in boundary) {
    const seq = await readTurnStartedSeq(db, conversationId, boundary.turn);
    if (seq === undefined) throwApiError(404, "Turn not found.");
    return { direction: "around", seq };
  }
  if ("message" in boundary) {
    const seq = await readMessageSeq(db, conversationId, boundary.message);
    if (seq === undefined) throwApiError(404, "Message not found.");
    return { direction: "around", seq };
  }
  const [direction, value] =
    "after" in boundary
      ? (["after", boundary.after] as const)
      : "around" in boundary
        ? (["around", boundary.around] as const)
        : (["before", boundary.before] as const);
  const cursor = decodeConversationCursor(app, {
    conversationId,
    cursor: value,
  });
  if (!cursor) throwApiError(400, "Invalid conversation cursor.");
  return { direction, seq: cursor.seq };
}

/**
 * Find the event that started a Turn. The `(conversation_id, type, seq)`
 * index reads only this Conversation's `turn_started` rows.
 */
async function readTurnStartedSeq(
  db: JuniorDatabase,
  conversationId: string,
  turnId: string,
): Promise<number | undefined> {
  const [row] = await db
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.type, "turn_started"),
        sql`${juniorConversationEvents.payload}->>'turnId' = ${turnId}`,
      ),
    )
    .limit(1);
  return row?.seq;
}

/**
 * Find the event that stored a Message. A fork copies its events with their
 * seq and payload, so the same id names one row in each Conversation.
 */
async function readMessageSeq(
  db: JuniorDatabase,
  conversationId: string,
  messageId: string,
): Promise<number | undefined> {
  const [row] = await db
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.type, "message"),
        sql`${juniorConversationEvents.payload}->>'messageId' = ${messageId}`,
      ),
    )
    .limit(1);
  return row?.seq;
}

/** Attach mentions and signed cursors to one bounded page of events. */
export async function conversationEventPageReport(
  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "state">,
  executor: JuniorSqlDatabase,
  args: {
    conversationId: string;
    eventHistory: ConversationEventPage["eventHistory"];
    page: {
      events: ConversationReportEvent[];
      nextSeq?: number;
      previousSeq?: number;
    };
  },
): Promise<ConversationEventPage> {
  const { conversationId, page } = args;
  const cursorAt = (seq: number) =>
    encodeConversationCursor(app, { conversationId, seq });
  return {
    events: (
      await attachConversationMentions(app, executor, conversationId, {
        events: page.events.map((event) =>
          formatConversationEventText(app, event),
        ),
      })
    ).events,
    eventHistory: args.eventHistory,
    ...(page.previousSeq === undefined
      ? undefined
      : { previousCursor: cursorAt(page.previousSeq) }),
    ...(page.nextSeq === undefined
      ? undefined
      : { nextCursor: cursorAt(page.nextSeq) }),
    generatedAt: new Date().toISOString(),
  };
}
