import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";

/**
 * Return a query for the newest Message in the outer Conversation that
 * matches the filter. It walks the message role index from the newest
 * Message.
 */
function latestMessageAtQuery(db: JuniorDatabase, filter: SQL) {
  return db
    .select({ createdAt: juniorThreadEvents.createdAt })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, juniorThreads.conversationId),
        eq(juniorThreadEvents.type, "message"),
        filter,
      ),
    )
    .orderBy(desc(juniorThreadEvents.createdAt), desc(juniorThreadEvents.seq))
    .limit(1);
}

/**
 * Return a query for the latest Message that a person sent to the outer
 * Conversation. It reads the transcript only: an agent history item is what
 * the model saw, so it does not say that a person spoke.
 */
export function latestUserMessageQuery(db: JuniorDatabase) {
  const payload = juniorThreadEvents.payload;
  // System Messages, such as events, carry the system Identity. A scalar
  // subquery, unlike a join or `exists`, keeps the newest-first index walk:
  // it reads entries only until the first Message from a user. An index
  // predicate cannot hold this check, because it reads another table.
  const authorKind = sql`(${db
    .select({ kind: juniorIdentities.kind })
    .from(juniorIdentities)
    .where(eq(juniorIdentities.id, juniorThreadEvents.actorIdentityId))})`;
  return latestMessageAtQuery(
    db,
    sql`${payload}->>'role' = 'user' and ${authorKind} = 'user'`,
  );
}

/**
 * Return SQL for when the outer Conversation last got a Message that a
 * reader would notice: a true user message or a Junior reply that the
 * transcript shows. Tools, status, Events, quiet replies, and progress acks
 * (`meta.progress`) do not count. It is null when there is no such Message.
 */
export function lastMessageAtSql(db: JuniorDatabase): SQL<Date | null> {
  const payload = juniorThreadEvents.payload;
  const message = latestUserMessageQuery(db);
  const reply = latestMessageAtQuery(
    db,
    sql`${payload}->>'role' = 'assistant' and (${payload}->'meta'->>'quiet') is distinct from 'true' and (${payload}->'meta'->>'progress') is distinct from 'true'`,
  );
  // `greatest` skips nulls.
  return sql<Date | null>`greatest((${message}), (${reply}))`.mapWith(
    juniorThreads.lastMessageAt,
  );
}

/**
 * Store `lastMessageAtSql` on the Conversation row. Event appends call this
 * in their transaction when they add a Message, so feed reads take the time
 * from the row.
 */
export async function refreshLastMessageAt(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<void> {
  const db = executor.db();
  // oxlint-disable-next-line junior/touch-conversation-detail -- the caller bumps in the same transaction.
  await db
    .update(juniorThreads)
    .set({ lastMessageAt: lastMessageAtSql(db) })
    .where(eq(juniorThreads.conversationId, conversationId));
}

/**
 * Read when the Conversation last got a Message that a reader would notice
 * (`lastMessageAtSql`), from its row. Undefined when it has none.
 */
export async function readLastMessageAtMs(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<number | undefined> {
  const [row] = await executor
    .db()
    .select({ lastMessageAt: juniorThreads.lastMessageAt })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId));
  return row?.lastMessageAt?.getTime();
}
