// Core's writes to the Conversation history: agent history items and History
// replacements, stored with no host side effect. The host's ingress creates
// the Conversation row before it schedules an input, and every event row
// references that row.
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

/**
 * An event that is not agent history, which core stores in the commit of a
 * step's messages, such as a host event of the prompt or a step fact.
 */
export type HostEvent = {
  type: string;
  schemaVersion: number;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  createdAtMs: number;
};

/** One agent history item to store, with its idempotency key and time. */
export type NewAgentHistoryItem = {
  item: AgentHistoryItem;
  idempotencyKey: string;
  createdAtMs: number;
};

/**
 * Appends the agent history items that one Turn writes, in order, at the
 * current History version. Skips an item whose idempotency key is already
 * stored. Call it under `withThreadEventLock`.
 */
export async function appendAgentHistory(
  executor: JuniorSqlDatabase,
  threadId: string,
  turnId: string,
  items: readonly NewAgentHistoryItem[],
): Promise<void> {
  const pending = await unseenEvents(executor, threadId, items);
  if (pending.length === 0) return;
  const cursor = await readEventCursor(executor, threadId);
  const rows = await insertEventRows(
    executor,
    threadId,
    cursor,
    pending.map(({ item, idempotencyKey, createdAtMs }) => ({
      type: item.type,
      ...encodeAgentHistoryPayload(item),
      idempotencyKey,
      turnId,
      createdAtMs,
    })),
  );
  await markSearchableEvents(executor, threadId, {
    nextSeq: cursor.nextSeq,
    types: rows.map((row) => row.type),
  });
}

/**
 * Appends the host events that one Turn stores with its prompt, in order, at
 * the current History version. Skips an event whose idempotency key is
 * already stored. Call it under `withThreadEventLock`.
 */
export async function appendHostEvents(
  executor: JuniorSqlDatabase,
  threadId: string,
  turnId: string,
  events: readonly HostEvent[],
): Promise<void> {
  const pending = await unseenEvents(executor, threadId, events);
  if (pending.length === 0) return;
  await insertEventRows(
    executor,
    threadId,
    await readEventCursor(executor, threadId),
    pending.map((event) => ({ ...event, turnId })),
  );
}

/**
 * Appends a Turn's agent history items, then the host events of its prompt,
 * as one write. Every commit that stores a prompt uses it, so the events go
 * wherever the prompt goes. Call it under `withThreadEventLock`.
 */
export async function appendTurnHistory(
  executor: JuniorSqlDatabase,
  threadId: string,
  turnId: string,
  items: readonly NewAgentHistoryItem[],
  events: readonly HostEvent[],
): Promise<void> {
  await appendAgentHistory(executor, threadId, turnId, items);
  await appendHostEvents(executor, threadId, turnId, events);
}

/**
 * Stores a History replacement that one Turn writes, as the first event of
 * the version after `cursor`'s. Call it under `withThreadEventLock`,
 * with the cursor read under the same lock.
 */
export async function replaceAgentHistory(
  executor: JuniorSqlDatabase,
  threadId: string,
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
  await insertHistoryReplacementRow(executor, threadId, cursor, {
    type: data.type,
    ...encodeAgentHistoryPayload(data),
    idempotencyKey,
    turnId,
    createdAtMs,
  });
}
