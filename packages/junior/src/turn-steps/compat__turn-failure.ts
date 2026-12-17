import {
  type ThreadTurnFailureCode,
  type ThreadTurnFailureReason,
  threadTurnFailureReasonSchema,
} from "@/threads/history";
import type { AgentUpdate } from "@/chat/child-agents/agent-update";
import { failedTurnUpdate } from "@/threads/turn-update";
import { CUT_OFF_ERRORS } from "@/chat/services/turn-result";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import type { TurnRecord } from "@/core/turn/state";
import type { TurnFailureCode } from "@/db/schema/turns";
import { REPLY_REFUSED_FAILURE_REASON } from "@/delivery/reply-failed";

export function compat__turnFailureLabels(failure: {
  failureCode?: TurnFailureCode | null;
  failureReason?: string | null;
}): {
  failureCode: ThreadTurnFailureCode;
  failureReason?: ThreadTurnFailureReason;
} {
  if (failure.failureReason === REPLY_REFUSED_FAILURE_REASON) {
    return { failureCode: "delivery_failed" };
  }
  const reason = threadTurnFailureReasonSchema.safeParse(failure.failureReason);
  const failureReason = reason.success ? reason.data : undefined;
  const failureCode =
    failure.failureCode === "model_failed" ||
    failureReason === "action_review_unavailable"
      ? "model_execution_failed"
      : "agent_run_failed";
  return failureReason ? { failureCode, failureReason } : { failureCode };
}

export async function compat__failedTurnUpdate(
  engineCtx: Pick<EngineContext, "executor">,
  turn: Pick<TurnRecord, "turnId" | "failureCode" | "failureReason">,
): Promise<AgentUpdate> {
  const { failureCode, failureReason } = compat__turnFailureLabels(turn);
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
