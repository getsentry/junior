import { and, asc, eq, inArray, sql, type SQLWrapper } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { sanitizePostgresJson } from "@/db/postgres-json";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";

type EventRowInsert = typeof juniorThreadEvents.$inferInsert;

export type NewEventRow = {
  type: string;
  schemaVersion: number;
  payload: Record<string, unknown>;
  idempotencyKey?: string | undefined;
  actorIdentityId?: string | undefined;
  turnId?: string | undefined;
  createdAtMs: number;
};

export type EventCursor = { nextSeq: number; historyVersion: number };

export async function readEventCursor(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<EventCursor> {
  const [row] = await executor
    .db()
    .select({
      maxSeq: sql<number | null>`max(${juniorThreadEvents.seq})`,
      maxHistoryVersion: sql<
        number | null
      >`max(${juniorThreadEvents.historyVersion})`,
    })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, threadId));
  return {
    nextSeq: row?.maxSeq == null ? 0 : Number(row.maxSeq) + 1,
    historyVersion:
      row?.maxHistoryVersion == null ? 0 : Number(row.maxHistoryVersion),
  };
}

export async function unseenEvents<T extends { idempotencyKey?: string }>(
  executor: JuniorSqlDatabase,
  threadId: string,
  events: readonly T[],
): Promise<T[]> {
  const keys = events.flatMap((event) =>
    event.idempotencyKey === undefined ? [] : [event.idempotencyKey],
  );
  const seen = new Set<string>();
  if (keys.length > 0) {
    const rows = await executor
      .db()
      .select({ key: juniorThreadEvents.idempotencyKey })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          inArray(juniorThreadEvents.idempotencyKey, keys),
        ),
      );
    for (const row of rows) if (row.key) seen.add(row.key);
  }
  return events.filter((event) => {
    if (event.idempotencyKey === undefined) return true;
    if (seen.has(event.idempotencyKey)) return false;
    seen.add(event.idempotencyKey);
    return true;
  });
}

export async function insertEventRows(
  executor: JuniorSqlDatabase,
  threadId: string,
  cursor: EventCursor,
  rows: readonly NewEventRow[],
): Promise<EventRowInsert[]> {
  return await insertAt(
    executor,
    threadId,
    cursor.historyVersion,
    rows.map((row, index) => ({ row, seq: cursor.nextSeq + index })),
  );
}

export async function insertHistoryReplacementRow(
  executor: JuniorSqlDatabase,
  threadId: string,
  cursor: EventCursor,
  row: NewEventRow,
): Promise<EventRowInsert> {
  const [inserted] = await insertAt(
    executor,
    threadId,
    cursor.historyVersion + 1,
    [{ row, seq: cursor.nextSeq }],
  );
  return inserted!;
}

async function insertAt(
  executor: JuniorSqlDatabase,
  threadId: string,
  historyVersion: number,
  rows: ReadonlyArray<{ row: NewEventRow; seq: number }>,
): Promise<EventRowInsert[]> {
  const values = rows.map(({ row, seq }): EventRowInsert => ({
    threadId: threadId,
    seq,
    historyVersion,
    schemaVersion: row.schemaVersion,
    idempotencyKey: row.idempotencyKey ?? null,
    type: row.type,
    payload: sanitizePostgresJson(row.payload),
    actorIdentityId: row.actorIdentityId ?? null,
    turnId: row.turnId ?? null,
    createdAt: new Date(row.createdAtMs),
  }));
  if (values.length === 0) return [];
  // oxlint-disable-next-line junior/touch-conversation-detail -- Each writer touches the detail: main's history store, and the host after a core step.
  await executor.db().insert(juniorThreadEvents).values(values);
  await storeEventWatermark(executor, threadId, rows[0]!.seq, rows.at(-1)!.seq);
  return values;
}

export function firstEventAtQuery(
  db: JuniorDatabase,
  threadId: SQLWrapper | string,
) {
  return db
    .select({ createdAt: juniorThreadEvents.createdAt })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, threadId))
    .orderBy(asc(juniorThreadEvents.seq))
    .limit(1);
}

async function storeEventWatermark(
  executor: JuniorSqlDatabase,
  threadId: string,
  firstSeq: number,
  lastSeq: number,
): Promise<void> {
  const db = executor.db();
  // oxlint-disable-next-line junior/touch-conversation-detail -- The caller touches the detail after its event insert.
  await db
    .update(juniorThreads)
    .set({
      lastEventSeq: lastSeq,
      firstEventAt: sql`case
        when ${juniorThreads.lastEventSeq} is null or ${juniorThreads.lastEventSeq} >= ${firstSeq}
        then (${firstEventAtQuery(db, threadId)})
        else ${juniorThreads.firstEventAt}
      end`,
    })
    .where(eq(juniorThreads.threadId, threadId));
}
