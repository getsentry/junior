import { eq } from "drizzle-orm";
import { withConversationEventLock } from "@/conversation-events/lock";
import type { EngineContext } from "@/core/engine-context";
import { appendAgentHistory } from "@/core/history/write";
import type { PromptMessage } from "@/core/prompt/assemble";
import {
  holdsLease,
  promptHistoryEntries,
  type TurnLease,
} from "@/core/turn/state";
import { juniorTurns } from "@/db/schema";

/**
 * Saves a model request's new messages, with the inputs it read, to history
 * before the model call, as main saves its prompt. A Turn that then fails or
 * stops keeps its input for the next Turn. False, with no write, when the
 * lease is lost.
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
      // The History now holds more than a stale reply's request measured.
      // The step's compaction check ran before this save.
      await executor
        .db()
        .update(juniorTurns)
        .set({ staleReplyInputTokens: null })
        .where(eq(juniorTurns.id, turn.turnId));
      return true;
    }),
  );
}
