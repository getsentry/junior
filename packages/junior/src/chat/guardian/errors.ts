import type { Review } from "@/chat/guardian/guardian";
import type { ToolActionDecision } from "@/chat/guardian/proposal";

export const ACTION_CONFIRMATION_INSTRUCTIONS = [
  "The action was not executed because explicit user confirmation is required.",
  "Do not retry it, or get the same outcome another way, until the user explicitly confirms this exact action.",
  "If the work that the user asked for needs this action, ask for that confirmation now, the way your instructions say to ask. Name the exact action, target, and material side effects. Otherwise, drop the action, and do not ask about it.",
  "Do not bring up Guardian or internal review, but say what stopped the action when the user asks.",
].join("\n");

export const ACTION_DENIAL_INSTRUCTIONS = [
  "This action did not run, and no approval makes it run, so do not ask for one.",
  "The reason comes from a check that sees only the messages and this action, so it can be wrong about a fact, such as whether a key is live. When the person's word shows that it is wrong, run the action again. Do not get the same content to that target another way.",
  "Finish the rest of the work, and hand over in this Thread what you made, without the secret or the private record.",
  "Report what did not run and the fact that stopped it, the way your instructions say to report, so that the person can correct that fact. It is what the check said, not your finding. Do not bring up Guardian or internal review, but say what stopped the action when the person asks.",
].join("\n");

export class ToolActionReviewUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(
      "Required action review is unavailable; the action was not executed.",
      {
        cause: options?.cause,
      },
    );
    this.name = "ToolActionReviewUnavailableError";
  }
}

export class ToolActionRejectedError extends Error {
  readonly decision: Exclude<ToolActionDecision, "allow">;
  readonly reason: string;
  readonly rule?: string | undefined;
  readonly effect?: Review["effect"];

  constructor(
    decision: Exclude<ToolActionDecision, "allow">,
    reason: string,
    assessment: {
      instructions?: string;
      rule?: string;
      effect?: Review["effect"];
    } = {},
  ) {
    const instructions =
      assessment.instructions ??
      (decision === "ask"
        ? ACTION_CONFIRMATION_INSTRUCTIONS
        : ACTION_DENIAL_INSTRUCTIONS);
    super(`${instructions}\nReason: ${reason}`);
    this.name = "ToolActionRejectedError";
    this.decision = decision;
    this.reason = reason;
    this.rule = assessment.rule;
    this.effect = assessment.effect;
  }
}

export class ToolActionReviewLimitError extends Error {
  constructor() {
    super("Action review rejected three consecutive tool execution attempts.");
    this.name = "ToolActionReviewLimitError";
  }
}
