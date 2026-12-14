import { and, eq, inArray, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads, juniorTurnInbox, juniorTurns } from "@/db/schema";
import { coreInputWaitsWhere } from "./status";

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

export async function compat__recordCoreProgress(
  db: JuniorDatabase,
  conversationId: string,
  atMs: number,
): Promise<void> {
  const conversation = juniorThreads;
  await db
    .update(conversation)
    .set({
      executionUpdatedAt: sql`greatest(coalesce(${conversation.executionUpdatedAt}, ${conversation.updatedAt}), ${new Date(atMs)})`,
      executionStatus: sql`case when ${conversation.executionStatus} = 'failed' then 'idle' else ${conversation.executionStatus} end`,
    })
    .where(eq(conversation.conversationId, conversationId));
}
