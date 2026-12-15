import type { AppContext } from "@/app/context-types";
import { readChildThreadSender } from "@/chat/child-agents/child-input";
import { getChildAgentLockName } from "@/chat/child-agents/ids";
import { starterUpdateInput } from "@/chat/child-agents/result";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { readAgentUpdate } from "@/turn-steps/agent-update";
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";
import { compat__enqueueUpdateOnMain } from "@/turn-steps/compat__agent-intake";
import { writeCoreAgentInput } from "@/turn-steps/ingress";

export type ThreadWake = {
  conversationId: string;
  inboundMessageId: string;
};

export async function deliverToThread(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  row: {
    conversationId: string;
    turnId: string;
    event: Record<string, unknown> | undefined;
  },
  compat__mainWorkQueue: ThreadWorkQueue,
): Promise<
  | { state: "sent"; wake: ThreadWake | undefined }
  | { state: "skipped" }
  | { state: "failed"; error: string }
> {
  const update = row.event && readAgentUpdate(row.event);
  if (!update) {
    return { state: "failed", error: "The event is not an agent update" };
  }
  const sender = await readChildThreadSender(app, row.conversationId);
  if (!sender) {
    return { state: "skipped" };
  }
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
