// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's events, failure notices and telemetry use
// main's failure labels and wording, so this maps a core Turn's stored
// failure to them.
import {
  type ConversationTurnFailureCode,
  type ConversationTurnFailureReason,
  conversationTurnFailureReasonSchema,
} from "@/chat/conversations/history";
import type { AgentUpdate } from "@/chat/child-agents/agent-update";
import { failedTurnUpdate } from "@/chat/conversations/turn-update";
import { CUT_OFF_ERRORS } from "@/chat/services/turn-result";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import type { TurnRecord } from "@/core/turn/state";
import type { TurnFailureCode } from "@/db/schema/turns";
import { REPLY_REFUSED_FAILURE_REASON } from "@/delivery/reply-failed";

/** Main's failure labels for a core Turn's stored failure. */
export function compat__turnFailureLabels(failure: {
  failureCode?: TurnFailureCode | null;
  failureReason?: string | null;
}): {
  failureCode: ConversationTurnFailureCode;
  failureReason?: ConversationTurnFailureReason;
} {
  // Main fails a Turn whose post failed with no reason
  // (src/chat/providers/slack/turn.ts:897-912).
  if (failure.failureReason === REPLY_REFUSED_FAILURE_REASON) {
    return { failureCode: "delivery_failed" };
  }
  const reason = conversationTurnFailureReasonSchema.safeParse(
    failure.failureReason,
  );
  // Main has no label for some core reasons, such as the time limit: main
  // stores its slice limit as `agent_run_failed` with no reason.
  const failureReason = reason.success ? reason.data : undefined;
  // Main ends a run whose action review cannot run as a failed model
  // execution.
  const failureCode =
    failure.failureCode === "model_failed" ||
    failureReason === "action_review_unavailable"
      ? "model_execution_failed"
      : "agent_run_failed";
  return failureReason ? { failureCode, failureReason } : { failureCode };
}

/**
 * Main's agent update for a core Turn that failed. For a failed model
 * request, main passes the reply's error text, or else its text, as the
 * failure text, and the cut-off error for final text that hit the output
 * limit (src/chat/task-execution/conversation-turn.ts:846).
 */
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
