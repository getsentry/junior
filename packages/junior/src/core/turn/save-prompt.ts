import { withConversationEventLock } from "@/conversation-events/lock";
import type { EngineContext } from "@/core/engine-context";
import { appendAgentHistory, appendHostEvents } from "@/core/history/write";
import type { PromptMessage } from "@/core/prompt/assemble";
import {
  clearStaleReplyMeasure,
  holdsLease,
  promptHistoryEntries,
  type TurnLease,
} from "@/core/turn/state";

/**
 * Saves a model request's new messages, with the inputs it read and the
 * host events of its fragments, to history before the model call, as main
 * saves its prompt. A Turn that then fails or stops keeps its input for the
 * next Turn. False, with no write, when the lease is lost.
 */
export async function savePrompt(
  { executor }: Pick<EngineContext, "executor">,
  turn: TurnLease & { conversationId: string; stepSeq: number },
  prompt: PromptMessage[],
): Promise<boolean> {
  return executor.transaction(() =>
    withConversationEventLock(executor, turn.conversationId, async () => {
      if (!(await holdsLease({ executor }, turn))) {
        return false;
      }
      await appendAgentHistory(
        executor,
        turn.conversationId,
        turn.turnId,
        promptHistoryEntries(turn, prompt),
      );
      await appendHostEvents(
        executor,
        turn.conversationId,
        turn.turnId,
        prompt.flatMap((entry) =>
          entry.source === "fragment" ? entry.events : [],
        ),
      );
      // The History now holds more than a stale reply's request measured.
      // The step's compaction check ran before this save.
      await clearStaleReplyMeasure({ executor }, turn.turnId);
      return true;
    }),
  );
}
