// Delivery of an outbox row to another Conversation's core inbox: a child
// agent's update to its parent. It writes the input in the row's
// transaction, and the caller wakes the target after the commit. Compat:
// while the parent's engine is main, main's intake takes it and wakes it.
import type { AppContext } from "@/app/context-types";
import { readChildConversationSender } from "@/chat/child-agents/child-input";
import { getChildAgentLockName } from "@/chat/child-agents/ids";
import { starterUpdateInput } from "@/chat/child-agents/result";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { readAgentUpdate } from "@/turn-steps/agent-update";
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";
import { compat__enqueueUpdateOnMain } from "@/turn-steps/compat__agent-intake";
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
 * mailbox drops it. A row that is no agent update `failed`. A `sent` row
 * that main's intake took has no wake left.
 */
export async function deliverToConversation(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  row: {
    conversationId: string;
    turnId: string;
    event: Record<string, unknown> | undefined;
  },
  compat__mainWorkQueue: ConversationWorkQueue,
): Promise<
  | { state: "sent"; wake: ConversationWake | undefined }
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
  const sent = await app.sql.withLock(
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
      if (!input) return undefined;
      // The parent's engine takes the update.
      if ((await compat__engineFor(app, input.conversationId)) === "main") {
        await compat__enqueueUpdateOnMain(app, input, compat__mainWorkQueue);
        return { wake: undefined };
      }
      await writeCoreAgentInput(app, input, {
        childActor: update.actor,
        senderTurnId: row.turnId,
      });
      return {
        wake: {
          conversationId: input.conversationId,
          inboundMessageId: input.inboundMessageId,
        },
      };
    },
  );
  if (!sent) {
    return { state: "skipped" };
  }
  return { state: "sent", wake: sent.wake };
}
