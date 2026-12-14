import { and, eq, inArray, sql } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import { sanitizePostgresJson } from "@/db/postgres-json";
import { juniorThreadEvents } from "@/db/schema";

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
  conversationId: string,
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
    .where(eq(juniorThreadEvents.conversationId, conversationId));
  return {
    nextSeq: row?.maxSeq == null ? 0 : Number(row.maxSeq) + 1,
    historyVersion:
      row?.maxHistoryVersion == null ? 0 : Number(row.maxHistoryVersion),
  };
}

export async function unseenEvents<T extends { idempotencyKey?: string }>(
  executor: JuniorSqlDatabase,
  conversationId: string,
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
          eq(juniorThreadEvents.conversationId, conversationId),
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
  conversationId: string,
  cursor: EventCursor,
  rows: readonly NewEventRow[],
): Promise<EventRowInsert[]> {
  return await insertAt(
    executor,
    conversationId,
    cursor.historyVersion,
    rows.map((row, index) => ({ row, seq: cursor.nextSeq + index })),
  );
}

export async function insertHistoryReplacementRow(
  executor: JuniorSqlDatabase,
  conversationId: string,
  cursor: EventCursor,
  row: NewEventRow,
): Promise<EventRowInsert> {
  const [inserted] = await insertAt(
    executor,
    conversationId,
    cursor.historyVersion + 1,
    [{ row, seq: cursor.nextSeq }],
  );
  return inserted!;
}

async function insertAt(
  executor: JuniorSqlDatabase,
  conversationId: string,
  historyVersion: number,
  rows: ReadonlyArray<{ row: NewEventRow; seq: number }>,
): Promise<EventRowInsert[]> {
  const values = rows.map(({ row, seq }): EventRowInsert => ({
    conversationId,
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
  return values;
}
