// Compat: delete it once main's readers read `junior_turns`. As main's
// markTurnFailed (chat/runtime/turn.ts), a failed Turn's person message stays
// in the thread context, marked as not answered.
import type { ThreadConversationState } from "@/chat/state/conversation";
import type { EngineContext } from "@/core/engine-context";
import { findFailedUnreadInputs } from "@/core/turn/inbox";
import { compat__personMessageId } from "./compat__message-id";

/**
 * Marks the Messages of failed Turns' unread inputs as not answered, and
 * returns their ids. No agent history holds those inputs.
 */
export async function compat__markFailedTurnMessages(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  conversation: ThreadConversationState,
): Promise<Set<string>> {
  const ids = new Set(
    (await findFailedUnreadInputs({ executor }, conversationId)).map(
      compat__personMessageId,
    ),
  );
  for (const message of conversation.messages) {
    if (ids.has(message.id)) {
      message.meta = {
        ...message.meta,
        replied: false,
        skippedReason: "reply failed",
      };
    }
  }
  return ids;
}
