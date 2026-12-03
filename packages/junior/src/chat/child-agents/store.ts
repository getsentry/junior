import { sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { readAgentConfig } from "@/chat/conversations/agent-config";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { readInboundMessageSender } from "@/chat/task-execution/message-sender";
import { hasUnreadInput } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import { hasPendingConversationDelivery } from "@/delivery/conversation-pending";
import { readChildConversationSender } from "./child-input";
import { listOpenChildAgents } from "./list";

/**
 * Read the name, agent type, fork flag, and title of one child Conversation,
 * for labels, from its binding, title, and agent config.
 */
export async function getChildAgentLabel(
  app: Pick<AppContext, "sql" | "stores">,
  childConversationId: string,
) {
  const [sender, options] = await Promise.all([
    readChildConversationSender(app, childConversationId),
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

/**
 * Return whether a child agent still works when its Turn ends with final
 * text: one of its own child agents has open work, or a result or message
 * from one of them waits to be delivered, or in its mailbox or core inbox.
 * That final text then goes to the parent as a message, not its result.
 */
export async function childAgentStillWorks(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
): Promise<boolean> {
  if ((await listOpenChildAgents(app, conversationId)).length > 0) {
    return true;
  }
  // On core, a child's Turn ends in the commit that writes its update's
  // outbox row, so a child that ended has a pending row until delivery.
  if (await hasPendingConversationDelivery(app, conversationId)) {
    return true;
  }
  const work = await getConversationWorkState({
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
  // On core, an update of a child that ended waits as an inbox row with
  // the sender's `agentUpdate`, read by no Turn yet.
  return await hasUnreadInput(
    { executor: app.sql },
    conversationId,
    sql`(${juniorTurnInbox.payload} -> 'agentUpdate') is not null`,
  );
}
