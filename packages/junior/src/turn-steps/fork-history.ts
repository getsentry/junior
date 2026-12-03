// The start history of a fork child on the core Turn engine, as main's
// `commitParentMessageFork` commits it before the child's first Turn starts.
import type { AppContext } from "@/app/context-types";
import { readChildConversationSender } from "@/chat/child-agents/child-input";
import { commitForkHistory } from "@/chat/child-agents/fork-history";
import type { UnreadInput } from "@/core/turn/inbox";
import { turnInputPayloadSchema } from "./input-payload";

/**
 * Commit the parent's history into a fork child before the Turn that reads
 * its first parent task starts. Placement admits a parent message only from
 * the child's stored parent. `commitForkHistory` commits nothing once the
 * child has agent history or a started Turn, so a later step or a rerun adds
 * nothing.
 */
export async function commitTurnForkHistory(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  conversationId: string,
  inputs: readonly UnreadInput[],
): Promise<void> {
  const parentMessage = inputs
    .map((input) => turnInputPayloadSchema.parse(input.payload).parentMessage)
    .find((message) => message !== undefined);
  if (!parentMessage?.fork) {
    return;
  }
  const sender = await readChildConversationSender(app, conversationId);
  if (!sender) {
    return;
  }
  await commitForkHistory(app, {
    childConversationId: conversationId,
    parentConversationId: sender.parentConversationId,
    parentToolCallId: parentMessage.parentToolCallId,
  });
}
