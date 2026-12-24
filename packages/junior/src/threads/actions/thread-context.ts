import { and, desc, eq, gte, lt, notInArray, sql } from "drizzle-orm";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { juniorThreadEvents, juniorTurnInbox } from "@/db/schema";
import type { ThreadEvent } from "@/threads/history";
import { inputMessageId } from "@/turn-records/input-message";
import { inputSource } from "@/turn-records/input-source";

const CURSOR_TURN_LOOKBACK = 10;

type CursorApp = Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">;

type TurnStartedEvent = ThreadEvent & {
  data: Extract<ThreadEvent["data"], { type: "turn_started" }>;
};

export function isTurnStarted(event: ThreadEvent): event is TurnStartedEvent {
  return event.data.type === "turn_started";
}

export async function loadThreadContextCursor(
  app: CursorApp,
  args: {
    threadId: string;
    turnId: string;
  },
): Promise<number | undefined> {
  const store = app.stores.events;
  const [started, completed] = await Promise.all([
    store.query(args.threadId, {
      limit: CURSOR_TURN_LOOKBACK,
      types: ["turn_started"],
    }),
    store.query(args.threadId, {
      limit: CURSOR_TURN_LOOKBACK,
      types: ["turn_completed"],
    }),
  ]);
  const finished = new Set(
    completed.events.flatMap((event) =>
      event.data.type === "turn_completed" && event.data.outcome !== "cancelled"
        ? [event.data.turnId]
        : [],
    ),
  );
  const previous = [...started.events]
    .reverse()
    .filter(isTurnStarted)
    .find(
      (event) =>
        event.data.turnId !== args.turnId && finished.has(event.data.turnId),
    );
  return previous
    ? await turnThreadContextCursor(app, args.threadId, previous)
    : undefined;
}

export async function loadThreadContextTrimFloor(
  app: CursorApp,
  args: { threadId: string; turnId: string },
): Promise<number | undefined> {
  const page = await app.stores.events.query(args.threadId, {
    limit: CURSOR_TURN_LOOKBACK + 1,
    types: ["turn_started"],
  });
  const started = page.events
    .filter(isTurnStarted)
    .filter((event) => event.data.turnId !== args.turnId)
    .slice(-CURSOR_TURN_LOOKBACK);
  const cursors: number[] = [];
  /* oxlint-disable no-await-in-loop -- At most 10 Turns, each a few indexed reads. */
  for (const event of started) {
    const cursor = await turnThreadContextCursor(app, args.threadId, event);
    if (cursor !== undefined) cursors.push(cursor);
  }
  /* oxlint-enable no-await-in-loop */
  return cursors.length > 0 ? Math.min(...cursors) : undefined;
}

export async function turnThreadContextCursor(
  app: CursorApp,
  threadId: string,
  started: TurnStartedEvent,
): Promise<number | undefined> {
  return isLegacyTurn(started)
    ? legacyThreadContextCursor(started)
    : await derivedThreadContextCursor(app, threadId, started);
}

function isLegacyTurn(started: TurnStartedEvent): boolean {
  return (
    started.data.threadContextThroughSeq !== undefined ||
    !z.uuid().safeParse(started.data.turnId).success
  );
}

function legacyThreadContextCursor(
  started: TurnStartedEvent,
): number | undefined {
  return started.data.threadContextThroughSeq;
}

async function derivedThreadContextCursor(
  { sql: executor }: CursorApp,
  threadId: string,
  started: TurnStartedEvent,
): Promise<number | undefined> {
  const db = executor.db();
  const inputs = await db
    .select({
      inputId: juniorTurnInbox.id,
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, started.data.turnId));
  const laterMessageIds = inputs
    .filter((input) => inputSource(input.source).kind !== "slack")
    .map(inputMessageId);
  const [summary] = await db
    .select({
      fromSeq: sql<
        number | null
      >`(${juniorThreadEvents.payload}->>'historyFromSeq')::int`,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "messages_summarized"),
        lt(juniorThreadEvents.seq, started.seq),
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(1);
  const messageId = sql<string>`${juniorThreadEvents.payload}->>'messageId'`;
  const [row] = await db
    .select({ seq: sql<number | null>`max(${juniorThreadEvents.seq})` })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "message"),
        gte(juniorThreadEvents.seq, Number(summary?.fromSeq ?? 0)),
        lt(juniorThreadEvents.seq, started.seq),
        laterMessageIds.length > 0
          ? notInArray(messageId, laterMessageIds)
          : undefined,
      ),
    );
  return row?.seq == null ? undefined : Number(row.seq);
}
