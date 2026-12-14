import {
  historyReplacementSchema,
  type AgentHistoryItem,
  type HistoryReplacement,
} from "./items";
import { encodeAgentHistoryPayload } from "./rows";
import {
  insertEventRows,
  insertHistoryReplacementRow,
  readEventCursor,
  unseenEvents,
  type EventCursor,
} from "@/thread-events/store";
import { markSearchableEvents } from "@/thread-events/search-watermark";
import type { JuniorSqlDatabase } from "@/db/db";

export type HostEvent = {
  type: string;
  schemaVersion: number;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  createdAtMs: number;
};

export type NewAgentHistoryItem = {
  item: AgentHistoryItem;
  idempotencyKey: string;
  createdAtMs: number;
};

export async function appendAgentHistory(
  executor: JuniorSqlDatabase,
  conversationId: string,
  turnId: string,
  items: readonly NewAgentHistoryItem[],
): Promise<void> {
  const pending = await unseenEvents(executor, conversationId, items);
  if (pending.length === 0) return;
  const cursor = await readEventCursor(executor, conversationId);
  const rows = await insertEventRows(
    executor,
    conversationId,
    cursor,
    pending.map(({ item, idempotencyKey, createdAtMs }) => ({
      type: item.type,
      ...encodeAgentHistoryPayload(item),
      idempotencyKey,
      turnId,
      createdAtMs,
    })),
  );
  await markSearchableEvents(executor, conversationId, {
    nextSeq: cursor.nextSeq,
    types: rows.map((row) => row.type),
  });
}

export async function appendHostEvents(
  executor: JuniorSqlDatabase,
  conversationId: string,
  turnId: string,
  events: readonly HostEvent[],
): Promise<void> {
  const pending = await unseenEvents(executor, conversationId, events);
  if (pending.length === 0) return;
  await insertEventRows(
    executor,
    conversationId,
    await readEventCursor(executor, conversationId),
    pending.map((event) => ({ ...event, turnId })),
  );
}

export async function appendTurnHistory(
  executor: JuniorSqlDatabase,
  conversationId: string,
  turnId: string,
  items: readonly NewAgentHistoryItem[],
  events: readonly HostEvent[],
): Promise<void> {
  await appendAgentHistory(executor, conversationId, turnId, items);
  await appendHostEvents(executor, conversationId, turnId, events);
}

export async function replaceAgentHistory(
  executor: JuniorSqlDatabase,
  conversationId: string,
  cursor: EventCursor,
  {
    replacement,
    turnId,
    idempotencyKey,
  }: {
    replacement: HistoryReplacement;
    turnId: string;
    idempotencyKey: string;
  },
): Promise<void> {
  const { data, createdAtMs } = historyReplacementSchema.parse(replacement);
  await insertHistoryReplacementRow(executor, conversationId, cursor, {
    type: data.type,
    ...encodeAgentHistoryPayload(data),
    idempotencyKey,
    turnId,
    createdAtMs,
  });
}
