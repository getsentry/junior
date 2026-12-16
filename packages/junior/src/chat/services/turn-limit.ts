import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import { formatSentryEventReference } from "@/chat/sentry-links";
import {
  buildProviderFailureResponse,
  buildTurnFailureResponse,
} from "@/chat/services/turn-failure-response";
import type { AppContext } from "@/app/context-types";

export class TurnSliceLimitExceededError extends Error {
  constructor(maxSlices: number) {
    super(`Agent turn exceeded execution limit (${maxSlices} slices)`);
    this.name = "TurnSliceLimitExceededError";
  }
}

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

function isDirectTurnExecutionLimitError(error: unknown): boolean {
  return (
    error instanceof TurnSliceLimitExceededError ||
    error instanceof TurnToolCallLimitExceededError ||
    error instanceof TurnBudgetExceededError
  );
}

export function isTurnExecutionLimitExceededError(error: unknown): boolean {
  if (isDirectTurnExecutionLimitError(error)) {
    return true;
  }
  return error instanceof Error && isDirectTurnExecutionLimitError(error.cause);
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

export function createTurnLimitGate(
  wrappedUp: boolean,
): (args: {
  assistantMessage: object;
  overLimit: boolean;
}) => "allow" | "wrap_up" | "stop" {
  let wrapUpStep: object | undefined;
  return ({ assistantMessage, overLimit }) => {
    if (assistantMessage === wrapUpStep) {
      return "wrap_up";
    }
    if (wrappedUp) {
      return "stop";
    }
    if (!overLimit) {
      return "allow";
    }
    wrappedUp = true;
    wrapUpStep = assistantMessage;
    return "wrap_up";
  };
}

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

export function buildTurnErrorResponse(
  app: Pick<AppContext, "config">,
  error: unknown,
  eventId: string,
): string {
  if (isTurnExecutionLimitExceededError(error)) {
    return buildTurnLimitResponse(app, eventId);
  }
  return (
    buildProviderFailureResponse(app, error, eventId) ??
    buildTurnFailureResponse(app, eventId)
  );
}
