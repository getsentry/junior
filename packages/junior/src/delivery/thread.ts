import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { readChildThreadSender } from "@/threads/sql/child-agents";
import { getChildAgentLockName } from "@/chat/child-agents/ids";
import { starterUpdateInput } from "@/chat/child-agents/result";
import { readAgentUpdate } from "@/chat/child-agents/turn-update";
import { writeCoreAgentInput } from "@/turn-inputs/ingress";

export type ThreadWake = {
  threadId: string;
  inboundMessageId: string;
};

export async function deliverToThread(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  row: {
    threadId: string;
    turnId: string;
    event: Record<string, unknown> | undefined;
  },
): Promise<
  | { state: "sent"; wake: ThreadWake | undefined }
  | { state: "skipped" }
  | { state: "failed"; error: string }
> {
  const update = row.event && readAgentUpdate(row.event);
  if (!update) {
    return { state: "failed", error: "The event is not an agent update" };
  }
  const sender = await readChildThreadSender(app, row.threadId);
  if (!sender) {
    return { state: "skipped" };
  }
  const sent = await app.sql.withLock(
    getChildAgentLockName(sender.parentThreadId),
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
      await writeCoreAgentInput(app, input, {
        childActor: update.actor,
        senderTurnId: row.turnId,
      });
      return {
        wake: {
          threadId: input.threadId,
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
