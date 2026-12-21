import type { AgentUpdate } from "@/chat/child-agents/agent-update";
import { failedTurnUpdate } from "@/threads/turn-update";
import { CUT_OFF_ERRORS } from "@/chat/services/turn-result";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import type { TurnRecord } from "@/core/turn/state";
import { turnFailureLabels } from "@/threads/turn-failure-labels";

export async function failedTurnAgentUpdate(
  engineCtx: Pick<EngineContext, "executor">,
  turn: Pick<TurnRecord, "turnId" | "failureCode" | "failureReason">,
): Promise<AgentUpdate> {
  const { failureCode, failureReason } = turnFailureLabels(turn);
  if (failureReason === "cut_off_output") {
    return failedTurnUpdate(failureCode, CUT_OFF_ERRORS.length);
  }
  if (turn.failureCode !== "model_failed") {
    return failedTurnUpdate(failureCode);
  }
  const facts = await loadTurnStepFacts(engineCtx, turn.turnId);
  let errorText: string | undefined;
  let replyText: string | undefined;
  for (const fact of facts) {
    if (fact.kind === "failed_reply_error") errorText = fact.text;
    if (fact.kind === "failed_reply") replyText = fact.text;
  }
  return failedTurnUpdate(failureCode, errorText ?? replyText);
}
