import { sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { listWatches } from "@/chat/events/store";
import { hasUnreadInput } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import { hasPendingThreadDelivery } from "@/chat/child-agents/pending-updates";
import { listOpenChildAgents } from "@/threads/sql/child-agents";

export async function childAgentStillWorks(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  threadId: string,
): Promise<boolean> {
  if ((await listOpenChildAgents(app, threadId)).length > 0) {
    return true;
  }
  if (await hasPendingThreadDelivery(app, threadId)) {
    return true;
  }
  if ((await listWatches(app, { threadId })).length > 0) {
    return true;
  }
  return await hasUnreadInput(
    { executor: app.sql },
    threadId,
    sql`(${juniorTurnInbox.payload} -> 'agentUpdate') is not null`,
  );
}
