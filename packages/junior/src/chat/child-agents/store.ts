import { sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { readAgentConfig } from "@/threads/sql/agent-config";
import { listWatches } from "@/chat/events/store";
import { hasUnreadInput } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import { hasPendingThreadDelivery } from "@/delivery/thread-pending";
import { readChildThreadSender } from "./child-input";
import { listOpenChildAgents } from "./list";

export async function getChildAgentLabel(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  childThreadId: string,
) {
  const [sender, options] = await Promise.all([
    readChildThreadSender(app, childThreadId),
    readAgentConfig(app, childThreadId),
  ]);
  return sender && options
    ? {
        agentName: sender.agentName ?? null,
        agentType: options.agentType ?? null,
        fork: options.fork ?? false,
        title: sender.title ?? null,
      }
    : undefined;
}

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
