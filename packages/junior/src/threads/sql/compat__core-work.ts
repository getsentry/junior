import { and, eq, inArray, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads, juniorTurnInbox, juniorTurns } from "@/db/schema";
import { coreInputWaitsWhere } from "./status";

export async function compat__coreWorkOpen(
  db: JuniorDatabase,
  threadId: string,
): Promise<boolean> {
  const [openTurn] = await db
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, threadId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .limit(1);
  if (openTurn) return true;
  const [waiting] = await db
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .where(coreInputWaitsWhere(threadId))
    .limit(1);
  return waiting !== undefined;
}

export async function compat__recordCoreProgress(
  db: JuniorDatabase,
  threadId: string,
  atMs: number,
): Promise<void> {
  const thread = juniorThreads;
  await db
    .update(thread)
    .set({
      executionUpdatedAt: sql`greatest(coalesce(${thread.executionUpdatedAt}, ${thread.updatedAt}), ${new Date(atMs)})`,
      executionStatus: sql`case when ${thread.executionStatus} = 'failed' then 'idle' else ${thread.executionStatus} end`,
    })
    .where(eq(thread.conversationId, threadId));
}
