import { withThreadEventLock } from "@/thread-events/lock";
import type { EngineContext } from "@/core/engine-context";
import { appendTurnHistory } from "@/core/history/write";
import { promptHostEvents, type PromptMessage } from "@/core/prompt/assemble";
import {
  promptHistoryEntries,
  promptInputReadEvents,
} from "@/core/turn/history-entries";
import { holdsLease, type TurnLease } from "@/core/turn/state";

export async function savePrompt(
  { executor }: Pick<EngineContext, "executor">,
  turn: TurnLease & { conversationId: string; stepSeq: number },
  prompt: PromptMessage[],
): Promise<boolean> {
  return executor.transaction(() =>
    withThreadEventLock(executor, turn.conversationId, async () => {
      if (!(await holdsLease({ executor }, turn))) {
        return false;
      }
      await appendTurnHistory(
        executor,
        turn.conversationId,
        turn.turnId,
        promptHistoryEntries(turn, prompt),
        [...promptHostEvents(prompt), ...promptInputReadEvents(prompt)],
      );
      return true;
    }),
  );
}
