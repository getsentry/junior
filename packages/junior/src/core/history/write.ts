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
} from "@/conversation-events/store";
import { markSearchableEvents } from "@/conversation-events/search-watermark";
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
 * stored. Call it under `withConversationEventLock`.
 */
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

/**
 * Appends the host events that one Turn stores with its prompt, in order, at
 * the current History version. Skips an event whose idempotency key is
 * already stored. Call it under `withConversationEventLock`.
 */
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

/**
 * Appends a Turn's agent history items, then the host events of its prompt,
 * as one write. Every commit that stores a prompt uses it, so the events go
 * wherever the prompt goes. Call it under `withConversationEventLock`.
 */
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

/**
 * Stores a History replacement that one Turn writes, as the first event of
 * the version after `cursor`'s. Call it under `withConversationEventLock`,
 * with the cursor read under the same lock.
 */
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
