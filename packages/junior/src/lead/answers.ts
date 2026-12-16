import type { Actor } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { findChildAgentThreadId } from "@/chat/child-agents/bindings";
import { messageChildAgent } from "@/chat/child-agents/create";
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { askToolCallId } from "@/inbox/request";
import type { InboxItem } from "@/inbox/store";
import { addThreadNote } from "@/threads/notes";
import { compat__coreChildInbox } from "@/turn-steps/compat__agent-intake";

/** Return an answer to the child that asked, if it still belongs here. */
export async function routeLeadAnswer(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversationId: string;
    childId: string;
    item: InboxItem;
    nowMs: number;
    queue: ThreadWorkQueue;
    text: string;
    actor: Actor;
  },
): Promise<boolean> {
  const { childId, conversationId, item, nowMs } = args;
  const toolCall = askToolCallId(item.subject.id, conversationId);
  if (!item.addedByTurnId || !toolCall || item.owner.kind !== "conversation")
    return false;
  const target = await findChildAgentThreadId(app, {
    parentConversationId: conversationId,
    target: childId,
  });
  if (target !== childId) return false;
  const key = "inbox-item:" + item.id + ":closed";
  const engine = await compat__engineFor(app, childId);
  await messageChildAgent(
    app,
    {
      actor: args.actor,
      childConversationId: childId,
      idempotencyKey: key,
      input: args.text,
      parentConversationId: conversationId,
      parentToolCallId: toolCall,
      parentTurnId: item.addedByTurnId,
    },
    engine === "core"
      ? { turnInbox: compat__coreChildInbox(app) }
      : { queue: args.queue },
    nowMs,
  );
  await addThreadNote(app, {
    conversationId,
    createdAtMs: nowMs,
    key,
    text: args.text,
  });
  return true;
}
