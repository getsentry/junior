// Conversations that wait for an event search index run. Each event write
// marks its Conversation in the write's own transaction, so a mark commits
// exactly when its events do. The event search heartbeat claims marks and
// queues one run for each, and the run ends its claim.
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorEventSearchPending } from "@/db/schema/event-search-pending";

/** Event types that have searchable text. Other events never match a query. */
export const SEARCHABLE_EVENT_TYPES = [
  "message",
  "message_updated",
  "user_message",
  "assistant_message",
  "tool_result",
] as const;

const searchableTypes: ReadonlySet<string> = new Set(SEARCHABLE_EVENT_TYPES);

// Longer than a run with all of its queue retries, so only a claim whose
// run never ended is claimed again.
const CLAIM_TTL_SECONDS = 15 * 60;

/**
 * Mark a Conversation for an index run when one of the written event types
 * is searchable. Call it in the transaction that writes the events.
 */
export async function markEventSearchPending(
  executor: JuniorSqlDatabase,
  conversationId: string,
  types: readonly string[],
): Promise<void> {
  if (!types.some((type) => searchableTypes.has(type))) return;
  const pending = juniorEventSearchPending;
  await executor
    .db()
    .insert(pending)
    .values({ conversationId })
    .onConflictDoUpdate({
      target: pending.conversationId,
      set: { claimedAt: null },
      // An unclaimed row is not written again. The conflict still locks it
      // until this transaction ends, so a claim skips it until then.
      where: isNotNull(pending.claimedAt),
    });
}

/** One claimed mark. `claim` names the claim, so only its own run ends it. */
export interface EventSearchClaim {
  conversationId: string;
  claim: string;
}

/**
 * Claim up to `limit` marked Conversations and return them. A claim skips
 * rows that a write holds, and claims again a row whose run never ended.
 */
export async function claimEventSearchPending(
  db: JuniorDatabase,
  limit: number,
): Promise<EventSearchClaim[]> {
  const pending = juniorEventSearchPending;
  const claimable = db
    .select({ conversationId: pending.conversationId })
    .from(pending)
    .where(
      or(
        isNull(pending.claimedAt),
        lt(
          pending.claimedAt,
          sql`now() - make_interval(secs => ${CLAIM_TTL_SECONDS})`,
        ),
      ),
    )
    .limit(limit)
    .for("update", { skipLocked: true });
  return await db
    .update(pending)
    .set({ claimedAt: sql`now()` })
    .where(inArray(pending.conversationId, claimable))
    .returning({
      conversationId: pending.conversationId,
      // Text keeps the microseconds that a JS Date drops.
      claim: sql<string>`${pending.claimedAt}::text`,
    });
}

/**
 * End one claim. With `more`, the next claim queues another run. A row that
 * a write marked again, or that a newer claim holds, stays for its own run.
 */
export async function endEventSearchClaim(
  db: JuniorDatabase,
  { conversationId, claim }: EventSearchClaim,
  more: boolean,
): Promise<void> {
  const pending = juniorEventSearchPending;
  const own = and(
    eq(pending.conversationId, conversationId),
    eq(pending.claimedAt, sql`${claim}::timestamptz`),
  );
  if (more) {
    await db.update(pending).set({ claimedAt: null }).where(own);
  } else {
    await db.delete(pending).where(own);
  }
}
