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
import type { TurnRecord } from "@/core/turn/state";
import type { TurnFailureCode } from "@/db/schema/turns";

/** Main's failure labels for a core Turn's stored failure. */
export function compat__turnFailureLabels(failure: {
  failureCode?: TurnFailureCode | null;
  failureReason?: string | null;
}): {
  failureCode: ConversationTurnFailureCode;
  failureReason?: ConversationTurnFailureReason;
} {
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
 * Main's agent update for a core Turn that failed. Main passes the cut-off
 * error of final text that hit the output limit as its failure text
 * (src/chat/task-execution/conversation-turn.ts:846).
 */
export function compat__failedTurnUpdate(
  failure: Pick<TurnRecord, "failureCode" | "failureReason">,
): AgentUpdate {
  const { failureCode, failureReason } = compat__turnFailureLabels(failure);
  return failedTurnUpdate(
    failureCode,
    failureReason === "cut_off_output" ? CUT_OFF_ERRORS.length : undefined,
  );
}
