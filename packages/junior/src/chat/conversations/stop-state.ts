// The stop state of a Conversation: when it stopped, the end of a stop, and
// the hold at the automated-turn limit. It imports only the database, so
// code that reads the stop, such as core intake, does not load the Turn and
// prompt modules.
import type { AppContext } from "@/app/context-types";
import { and, asc, eq, inArray, lte, sql, type SQL } from "drizzle-orm";
import { nextDetailVersion } from "@/chat/conversations/sql/detail-version";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import {
  conversationSubtree,
  conversationSubtreeColumns,
} from "@/chat/conversations/sql/subtree";
import { withConversationEventLock } from "@/conversation-events/lock";
import { juniorConversations } from "@/db/schema";

async function readHolds(app: Pick<AppContext, "sql">, conversationId: string) {
  const [row] = await app.sql
    .db()
    .select({
      automatedTurnLimitAt: juniorConversations.automatedTurnLimitAt,
      stoppedAt: juniorConversations.stoppedAt,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId))
    .limit(1);
  return row;
}

/** Return when a Conversation stopped, or undefined when it is not stopped. */
export async function getConversationStoppedAtMs(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<number | undefined> {
  return (await readHolds(app, conversationId))?.stoppedAt?.getTime();
}

/**
 * Return when a Conversation stopped, and whether it holds automated input
 * at the automated-turn limit.
 */
export async function getConversationHolds(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<{ stoppedAtMs: number | undefined; atTurnLimit: boolean }> {
  const row = await readHolds(app, conversationId);
  return {
    stoppedAtMs: row?.stoppedAt?.getTime(),
    atTurnLimit: Boolean(row?.automatedTurnLimitAt),
  };
}

/**
 * Return whether a Conversation holds automated input: it is stopped, or it
 * reached the automated-turn limit. Status and failure do not hold input.
 */
export async function isHoldingAutomatedInput(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const row = await readHolds(app, conversationId);
  return Boolean(row?.stoppedAt || row?.automatedTurnLimitAt);
}

/**
 * Hold a Conversation's automated input at the limit, from `at`, and set
 * `needs_input`. Core's placement reads the hold too.
 */
export async function setAutomatedTurnLimit(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  at: Date | SQL,
): Promise<void> {
  await app.sql.transaction(async () => {
    // The executor's transaction nests as a savepoint inside a caller's
    // lock. A Drizzle transaction would commit the caller's.
    const tx = app.sql.db();
    await tx
      .update(juniorConversations)
      .set({ automatedTurnLimitAt: at, detailVersion: nextDetailVersion })
      .where(eq(juniorConversations.conversationId, conversationId));
    await setConversationStatus(tx, [conversationId], {
      status: "needs_input",
    });
  });
}

/**
 * End the stop of a Conversation and of the child agents below it, and its
 * own automated-turn limit hold, for new work sent at `sentAtMs`: a
 * person's input, or new work from its parent. A stop ends only for work
 * sent after it, and only for Conversations that stopped no later than
 * this one, so dropped input and a later stop of one child agent stay.
 */
export async function resumeConversationTree(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  sentAtMs: number,
): Promise<void> {
  const subtree = sql`(select ${conversationSubtreeColumns.conversationId} from ${conversationSubtree([conversationId])})`;
  const executor = app.sql;
  // The Conversation lock comes before the rows, as for every writer under
  // that lock, such as an Event append. Rows first could deadlock with them.
  await withConversationEventLock(executor, conversationId, () =>
    executor.transaction(async () => {
      // The executor's transaction nests as a savepoint inside a caller's
      // lock. A Drizzle transaction would commit the caller's.
      const tx = executor.db();
      const rows = await tx
        .select({
          automatedTurnLimitAt: juniorConversations.automatedTurnLimitAt,
          conversationId: juniorConversations.conversationId,
          stoppedAt: juniorConversations.stoppedAt,
        })
        .from(juniorConversations)
        .where(inArray(juniorConversations.conversationId, subtree))
        .orderBy(asc(juniorConversations.conversationId))
        .for("update");
      const own = rows.find((row) => row.conversationId === conversationId);
      if (own?.automatedTurnLimitAt) {
        // Before the status write below, so it does not read the hold. The
        // Turn of the new work sets the status.
        await tx
          .update(juniorConversations)
          .set({ automatedTurnLimitAt: null, detailVersion: nextDetailVersion })
          .where(eq(juniorConversations.conversationId, conversationId));
      }
      const stoppedAt = own?.stoppedAt;
      if (!stoppedAt || sentAtMs <= stoppedAt.getTime()) {
        return;
      }
      const resumed = await tx
        .update(juniorConversations)
        .set({ stoppedAt: null, detailVersion: nextDetailVersion })
        .where(
          and(
            inArray(juniorConversations.conversationId, subtree),
            lte(juniorConversations.stoppedAt, stoppedAt),
          ),
        )
        .returning({ conversationId: juniorConversations.conversationId });
      // The next Turn sets `working`. A child agent with no new work waits.
      await setConversationStatus(
        tx,
        resumed.map((row) => row.conversationId),
        { status: "idle", replaces: "stopped" },
      );
    }),
  );
}
