// Compat: exists only so main's readers keep working; delete the mailbox
// read once they read `junior_turns`. A failed queue send can follow a
// saved web message. Main saved it when its mailbox holds the message id;
// core saved it when a core input has the id as its idempotency key. A
// retry can reach the other engine after a flip of the configured engine.
import type { AppContext } from "@/app/context-types";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { hasInput } from "@/core/turn/inbox";

/** Compat: whether the engine saved the web message before a failed send. */
export async function compat__webMessageSaved(
  app: Pick<AppContext, "config" | "sql" | "state">,
  args: { conversationId: string; messageId: string },
): Promise<boolean> {
  await app.state.connect();
  const work = await getConversationWorkState({
    conversationId: args.conversationId,
    state: app.state,
  });
  return (
    work?.execution.inboundMessageIds.includes(args.messageId) === true ||
    (await hasInput(
      { executor: app.sql },
      { conversationId: args.conversationId, idempotencyKey: args.messageId },
    ))
  );
}
