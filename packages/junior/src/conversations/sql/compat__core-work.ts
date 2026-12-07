// Compat: exists only while main's Turn engine can run beside core; delete it
// with main's mailbox. After a flip of `JUNIOR_TURN_ENGINE`, one engine's
// work can end while the other's still runs.
import { and, eq, inArray, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorConversations, juniorTurnInbox, juniorTurns } from "@/db/schema";
import { coreInputWaitsWhere } from "./status";

/**
 * Whether core has an open Turn or an input that waits for one. Main's work
 * that ends with no Turn end keeps `working` while it does.
 */
export async function compat__coreWorkOpen(
  db: JuniorDatabase,
  conversationId: string,
): Promise<boolean> {
  const [openTurn] = await db
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .limit(1);
  if (openTurn) return true;
  const [waiting] = await db
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .where(coreInputWaitsWhere(conversationId))
    .limit(1);
  return waiting !== undefined;
}

/**
 * Moves the Conversation's execution time to `atMs`, as main's execution
 * writes do at a Turn's start and end. listAgents orders by it, and the API
 * shows it as `lastProgressAt`. It never moves back. As main's next Turn
 * does, it also ends a `failed` execution that main left when its retries
 * ran out, which auto-archive and reports would read forever.
 */
export async function compat__recordCoreProgress(
  db: JuniorDatabase,
  conversationId: string,
  atMs: number,
): Promise<void> {
  const conversation = juniorConversations;
  await db
    .update(conversation)
    .set({
      executionUpdatedAt: sql`greatest(coalesce(${conversation.executionUpdatedAt}, ${conversation.updatedAt}), ${new Date(atMs)})`,
      executionStatus: sql`case when ${conversation.executionStatus} = 'failed' then 'idle' else ${conversation.executionStatus} end`,
    })
    .where(eq(conversation.conversationId, conversationId));
}
