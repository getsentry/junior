import type { TurnFailureCode } from "@/db/schema/turns";
import { REPLY_REFUSED_FAILURE_REASON } from "@/delivery/reply-failed";
import {
  threadTurnFailureCodeSchema,
  threadTurnFailureReasonSchema,
  type StoredTurnFailureCode,
  type ThreadTurnFailureCode,
  type ThreadTurnFailureReason,
} from "@/threads/history";

type TurnFailureLabels = {
  failureCode: ThreadTurnFailureCode;
  failureReason?: ThreadTurnFailureReason;
};

export function turnFailureLabels(failure: {
  failureCode?: StoredTurnFailureCode | TurnFailureCode | null;
  failureReason?: string | null;
}): TurnFailureLabels {
  const reason = threadTurnFailureReasonSchema.safeParse(failure.failureReason);
  const failureReason = reason.success ? reason.data : undefined;
  const legacy = legacyTurnFailureLabels(failure.failureCode, failureReason);
  if (legacy) return legacy;
  if (
    failure.failureCode === "delivery_failed" ||
    failure.failureReason === REPLY_REFUSED_FAILURE_REASON
  ) {
    return { failureCode: "delivery_failed" };
  }
  const failureCode =
    failure.failureCode === "model_failed" ||
    failureReason === "action_review_unavailable"
      ? "model_execution_failed"
      : "agent_run_failed";
  return failureReason ? { failureCode, failureReason } : { failureCode };
}

function legacyTurnFailureLabels(
  failureCode: StoredTurnFailureCode | TurnFailureCode | null | undefined,
  failureReason: ThreadTurnFailureReason | undefined,
): TurnFailureLabels | undefined {
  if (failureCode === "delivery_failed") return undefined;
  const label = threadTurnFailureCodeSchema.safeParse(failureCode);
  if (!label.success) return undefined;
  return failureReason
    ? { failureCode: label.data, failureReason }
    : { failureCode: label.data };
}
