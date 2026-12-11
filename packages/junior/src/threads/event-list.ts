import type { User } from "@sentry/junior-plugin-api";
import { and, eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { readThreadAccessFromSql } from "./access";
import { decodeThreadCursor, encodeThreadCursor } from "./cursor";
import {
  readThreadEventPage,
  readThreadEventPageAfter,
  readThreadEventPageAround,
} from "./event-page";
import { formatThreadEventText } from "./display-markdown";
import { attachThreadMentions } from "./mentions";
import { readThreadRecordFromSql } from "./record";
import { threadEventHistory } from "./summary";
import { throwApiError } from "@/api/http";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";
import {
  THREAD_EVENT_PAGE_LIMIT,
  type ThreadEventPage,
  type ThreadReportEvent,
} from "./schema/thread";

/**
 * Where one page starts. Cursors come from earlier pages. A link target
 * (`event` seq, `turn` id, or `message` id) asks for the page around it, so
 * the dashboard opens a linked row with one request.
 */
type ThreadEventsBoundary =
  | { after: string }
  | { around: string }
  | { before: string }
  | { event: number }
  | { message: string }
  | { turn: string };

/** Read one bounded page of reporting events before, after, or around a boundary. */
export async function readThreadEvents(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  conversationId: string,
  boundary: ThreadEventsBoundary,
  options: {
    limit?: number;
    viewer?: User;
  } = {},
): Promise<ThreadEventPage | undefined> {
  const executor = app.sql;
  const db = executor.db();
  const record = await readThreadRecordFromSql(db, conversationId);
  if (!record) return undefined;

  const position = await boundaryPosition(app, db, conversationId, boundary);
  const accessByConversation = await readThreadAccessFromSql(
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
    limit: options.limit ?? THREAD_EVENT_PAGE_LIMIT,
  };
  const page: Awaited<ReturnType<typeof readThreadEventPageAround>> =
    transcriptPurgedAtMs !== undefined
      ? { events: [] }
      : position.direction === "after"
        ? await readThreadEventPageAfter(app, {
            ...pageArgs,
            afterSeq: position.seq,
          })
        : position.direction === "around"
          ? await readThreadEventPageAround(app, {
              ...pageArgs,
              seq: position.seq,
            })
          : await readThreadEventPage(app, {
              ...pageArgs,
              beforeSeq: position.seq,
            });
  return await threadEventPageReport(app, executor, {
    conversationId,
    eventHistory: threadEventHistory({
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
  boundary: ThreadEventsBoundary,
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
  const cursor = decodeThreadCursor(app, {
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
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.type, "turn_started"),
        sql`${juniorThreadEvents.payload}->>'turnId' = ${turnId}`,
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
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.type, "message"),
        sql`${juniorThreadEvents.payload}->>'messageId' = ${messageId}`,
      ),
    )
    .limit(1);
  return row?.seq;
}

/** Attach mentions and signed cursors to one bounded page of events. */
export async function threadEventPageReport(
  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "state">,
  executor: JuniorSqlDatabase,
  args: {
    conversationId: string;
    eventHistory: ThreadEventPage["eventHistory"];
    page: {
      events: ThreadReportEvent[];
      nextSeq?: number;
      previousSeq?: number;
    };
  },
): Promise<ThreadEventPage> {
  const { conversationId, page } = args;
  const cursorAt = (seq: number) =>
    encodeThreadCursor(app, { conversationId, seq });
  return {
    events: (
      await attachThreadMentions(app, executor, conversationId, {
        events: page.events.map((event) => formatThreadEventText(app, event)),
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
