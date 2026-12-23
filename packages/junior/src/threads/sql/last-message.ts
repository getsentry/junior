import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";

function latestMessageAtQuery(db: JuniorDatabase, filter: SQL) {
  return db
    .select({ createdAt: juniorThreadEvents.createdAt })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, juniorThreads.threadId),
        eq(juniorThreadEvents.type, "message"),
        filter,
      ),
    )
    .orderBy(desc(juniorThreadEvents.createdAt), desc(juniorThreadEvents.seq))
    .limit(1);
}

export function latestUserMessageQuery(db: JuniorDatabase) {
  const payload = juniorThreadEvents.payload;
  const authorKind = sql`(${db
    .select({ kind: juniorIdentities.kind })
    .from(juniorIdentities)
    .where(eq(juniorIdentities.id, juniorThreadEvents.actorIdentityId))})`;
  return latestMessageAtQuery(
    db,
    sql`${payload}->>'role' = 'user' and ${authorKind} = 'user'`,
  );
}

const notLegacyQuietReplySql = sql`(${juniorThreadEvents.payload}->'meta'->>'quiet') is distinct from 'true' and (${juniorThreadEvents.payload}->'meta'->>'progress') is distinct from 'true'`;

export function lastMessageAtSql(db: JuniorDatabase): SQL<Date | null> {
  const payload = juniorThreadEvents.payload;
  const message = latestUserMessageQuery(db);
  const reply = latestMessageAtQuery(
    db,
    sql`${payload}->>'role' = 'assistant' and ${notLegacyQuietReplySql}`,
  );
  return sql<Date | null>`greatest((${message}), (${reply}))`.mapWith(
    juniorThreads.lastMessageAt,
  );
}

export async function refreshLastMessageAt(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<void> {
  const db = executor.db();
  // oxlint-disable-next-line junior/touch-conversation-detail -- the caller bumps in the same transaction.
  await db
    .update(juniorThreads)
    .set({ lastMessageAt: lastMessageAtSql(db) })
    .where(eq(juniorThreads.threadId, threadId));
}

export async function readLastMessageAtMs(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<number | undefined> {
  const [row] = await executor
    .db()
    .select({ lastMessageAt: juniorThreads.lastMessageAt })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return row?.lastMessageAt?.getTime();
}
