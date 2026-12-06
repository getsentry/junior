// Delivery of an outbox row to another Conversation's core inbox: a child
// agent's update to its parent. It writes the input in the row's
// transaction, and the caller wakes the target after the commit.
import type { AppContext } from "@/app/context-types";
import { readChildConversationSender } from "@/chat/child-agents/child-input";
import { getChildAgentLockName } from "@/chat/child-agents/ids";
import { starterUpdateInput } from "@/chat/child-agents/result";
import { readAgentUpdate } from "@/turn-steps/agent-update";
import { writeCoreAgentInput } from "@/turn-steps/ingress";

/** The input to wake after the commit of a delivered row. */
export type ConversationWake = {
  conversationId: string;
  inboundMessageId: string;
};

/**
 * Writes the update of one outbox row to the inbox of its sender's stored
 * parent, as main sends it to the parent it reads at the update. An update
 * of a sender that has no parent now, or is stopped, is `skipped`, as main's
 * mailbox drops it. A row that is no agent update `failed`.
 */
export async function deliverToConversation(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  row: {
    conversationId: string;
    turnId: string;
    event: Record<string, unknown> | undefined;
  },
): Promise<
  | { state: "sent"; wake: ConversationWake }
  | { state: "skipped" }
  | { state: "failed"; error: string }
> {
  const update = row.event && readAgentUpdate(row.event);
  if (!update) {
    return { state: "failed", error: "The event is not an agent update" };
  }
  const sender = await readChildConversationSender(app, row.conversationId);
  if (!sender) {
    return { state: "skipped" };
  }
  // The parent's child agent lock orders sibling updates, so each one's
  // `waiting_on` sees the updates written before it.
  const message = await app.sql.withLock(
    getChildAgentLockName(sender.parentConversationId),
    async () => {
      const input = await starterUpdateInput(app, {
        actor: update.actor,
        messageKey: row.turnId,
        sender,
        turnId: row.turnId,
        stillWorks: update.stillWorks,
        update: { status: update.status, text: update.text },
      });
      if (input) {
        await writeCoreAgentInput(app, input, {
          childActor: update.actor,
          senderTurnId: row.turnId,
        });
      }
      return input;
    },
  );
  if (!message) {
    return { state: "skipped" };
  }
  return {
    state: "sent",
    wake: {
      conversationId: message.conversationId,
      inboundMessageId: message.inboundMessageId,
    },
  };
}
