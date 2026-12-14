import type { ThreadState } from "@/chat/state/thread";
import type { EngineContext } from "@/core/engine-context";
import { findFailedUnreadInputs } from "@/core/turn/inbox";
import { compat__personMessageId } from "./compat__message-id";

export async function compat__markFailedTurnMessages(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  conversation: ThreadState,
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
