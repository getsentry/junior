// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's events, failure notices and telemetry use
// main's failure labels, so this maps a core Turn's stored failure to them.
import {
  type ConversationTurnFailureCode,
  type ConversationTurnFailureReason,
  conversationTurnFailureReasonSchema,
} from "@/chat/conversations/history";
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
