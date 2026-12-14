import { sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { readAgentConfig } from "@/threads/agent-config";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { readInboundMessageSender } from "@/chat/task-execution/message-sender";
import { hasUnreadInput } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import { hasPendingThreadDelivery } from "@/delivery/thread-pending";
import { readChildThreadSender } from "./child-input";
import { listOpenChildAgents } from "./list";

export async function getChildAgentLabel(
  app: Pick<AppContext, "sql" | "stores">,
  childConversationId: string,
) {
  const [sender, options] = await Promise.all([
    readChildThreadSender(app, childConversationId),
    readAgentConfig(app, childConversationId),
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
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
): Promise<boolean> {
  if ((await listOpenChildAgents(app, conversationId)).length > 0) {
    return true;
  }
  if (await hasPendingThreadDelivery(app, conversationId)) {
    return true;
  }
  const work = await getThreadWorkState({
    state: app.state,
    conversationId,
  });
  if (
    (work?.messages ?? []).some(
      (message) => readInboundMessageSender(message) !== undefined,
    )
  ) {
    return true;
  }
  return await hasUnreadInput(
    { executor: app.sql },
    conversationId,
    sql`(${juniorTurnInbox.payload} -> 'agentUpdate') is not null`,
  );
}
