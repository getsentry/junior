import {
  ToolActionRejectedError,
  type ToolActionReviewResult,
} from "@/chat/guardian/gate";

/** The Guardian decision and rule that a reviewed tool call's span records. */
export function guardianSpanAttributes(
  review: ToolActionReviewResult,
): Record<string, string> | undefined {
  const decision = review.allowed
    ? review.decision
    : review.error instanceof ToolActionRejectedError
      ? review.error
      : undefined;
  if (!decision) {
    return undefined;
  }
  return {
    "app.guardian.decision": decision.decision,
    ...(decision.rule ? { "app.guardian.rule": decision.rule } : undefined),
    ...(decision.effect
      ? { "app.guardian.effect": decision.effect }
      : undefined),
  };
}
