import { and, eq, sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import { juniorTurnOutbox } from "@/db/schema";
import { threadDestinationKey } from "@/chat/child-agents/update-destination";

export async function hasPendingThreadDelivery(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<boolean> {
  const rows = await app.sql
    .db()
    .select({ one: sql`1` })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.state, "pending"),
        eq(juniorTurnOutbox.destinationKey, threadDestinationKey(threadId)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function listPendingThreadSenders(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<Set<string>> {
  const rows = await app.sql
    .db()
    .selectDistinct({ threadId: juniorTurnOutbox.threadId })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.state, "pending"),
        eq(juniorTurnOutbox.destinationKey, threadDestinationKey(threadId)),
      ),
    );
  return new Set(rows.map((row) => row.threadId));
}
