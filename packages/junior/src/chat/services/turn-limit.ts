import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import { formatSentryEventReference } from "@/chat/sentry-links";
import type { AppContext } from "@/app/context-types";

export class TurnToolCallLimitExceededError extends Error {
  constructor(maxToolCalls: number) {
    super(`Agent turn exceeded execution limit (${maxToolCalls} tool calls)`);
    this.name = "TurnToolCallLimitExceededError";
  }
}

export class TurnBudgetExceededError extends Error {
  constructor(maxCostUsd: number) {
    super(`Agent turn exceeded execution limit ($${maxCostUsd} budget)`);
    this.name = "TurnBudgetExceededError";
  }
}

export const TURN_LIMIT_WRAP_UP_MESSAGE =
  "This Turn used its execution budget, so all tools are disabled, also " +
  `in ${CODEMODE_TOOL_NAME} scripts. Do not call a tool again in this Turn. ` +
  "Reply now with what you finished, what is left, and how to continue.";

export const MAX_FAILED_ANSWER_CALLS_PAST_LIMIT = 2;

export const GATED_TURN_LIMIT_WRAP_UP_MESSAGE =
  "This Turn used its execution budget, so every other tool is disabled, also " +
  `in ${CODEMODE_TOOL_NAME} scripts. Call \`${REPLY_TOOL_NAME}\` now with what you ` +
  `finished, what is left, and how to continue, or \`${REPORT_BLOCKED_TOOL_NAME}\` ` +
  "when the work cannot continue.";

export function buildTurnLimitResponse(
  app: Pick<AppContext, "config">,
  eventId: string,
): string {
  return (
    "I couldn't finish this request because this turn reached its execution limit. " +
    "Please try again with a smaller or more specific request. " +
    `Reference: ${formatSentryEventReference(app, eventId)}.`
  );
}
