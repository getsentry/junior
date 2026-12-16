import type { ThreadState } from "@/chat/state/thread";
import type { EngineContext } from "@/core/engine-context";
import { findFailedUnreadInputs } from "@/core/turn/inbox";
import { compat__personMessageId } from "./compat__message-id";

export async function compat__markFailedTurnMessages(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  thread: ThreadState,
): Promise<Set<string>> {
  const ids = new Set(
    (await findFailedUnreadInputs({ executor }, threadId)).map(
      compat__personMessageId,
    ),
  );
  for (const message of thread.messages) {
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
