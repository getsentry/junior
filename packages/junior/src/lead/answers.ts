import type { Actor } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { findChildAgentThreadId } from "@/chat/child-agents/bindings";
import { messageChildAgent } from "@/chat/child-agents/create";
import { askToolCallId } from "@/inbox/request";
import type { InboxItem } from "@/inbox/store";
import { addThreadNote } from "@/threads/notes";
import { coreTurnInbox } from "@/turn-steps/ingress";

export async function routeLeadAnswer(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    threadId: string;
    childId: string;
    item: InboxItem;
    nowMs: number;
    text: string;
    actor: Actor;
  },
): Promise<boolean> {
  const { childId, threadId, item, nowMs } = args;
  const toolCall = askToolCallId(item.subject.id, threadId);
  if (!item.addedByTurnId || !toolCall || item.owner.kind !== "conversation")
    return false;
  const target = await findChildAgentThreadId(app, {
    parentThreadId: threadId,
    target: childId,
  });
  if (target !== childId) return false;
  const key = "inbox-item:" + item.id + ":closed";
  await messageChildAgent(
    app,
    {
      actor: args.actor,
      childThreadId: childId,
      idempotencyKey: key,
      input: args.text,
      parentThreadId: threadId,
      parentToolCallId: toolCall,
      parentTurnId: item.addedByTurnId,
    },
    { turnInbox: coreTurnInbox(app) },
    nowMs,
  );
  await addThreadNote(app, {
    threadId,
    createdAtMs: nowMs,
    key,
    text: args.text,
  });
  return true;
}
