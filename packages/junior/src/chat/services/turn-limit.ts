import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import { formatSentryEventReference } from "@/chat/sentry-links";
import {
  buildProviderFailureResponse,
  buildTurnFailureResponse,
} from "@/chat/services/turn-failure-response";
import type { AppContext } from "@/app/context-types";

/** Terminal failure when one turn uses too many execution slices. */
export class TurnSliceLimitExceededError extends Error {
  constructor(maxSlices: number) {
    super(`Agent turn exceeded execution limit (${maxSlices} slices)`);
    this.name = "TurnSliceLimitExceededError";
  }
}

/** Terminal failure when one turn uses too many tool calls. */
export class TurnToolCallLimitExceededError extends Error {
  constructor(maxToolCalls: number) {
    super(`Agent turn exceeded execution limit (${maxToolCalls} tool calls)`);
    this.name = "TurnToolCallLimitExceededError";
  }
}

/** Terminal failure when one turn spends past its cost budget. */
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

/** True when a turn hit a hard execution limit, including one Error.cause wrap. */
export function isTurnExecutionLimitExceededError(error: unknown): boolean {
  if (isDirectTurnExecutionLimitError(error)) {
    return true;
  }
  return error instanceof Error && isDirectTurnExecutionLimitError(error.cause);
}

/**
 * The result of a tool call that Junior blocks once a turn is out of budget,
 * as a direct call or as a call in a script. It names no single tool: the
 * model can reach a tool directly or through a script, so the message closes
 * both paths. The tool list stays the same, so the provider cache stays valid.
 */
export const TURN_LIMIT_WRAP_UP_MESSAGE =
  "This Turn used its execution budget, so all tools are disabled, also " +
  `in ${CODEMODE_TOOL_NAME} scripts. Do not call a tool again in this Turn. ` +
  "Reply now with what you finished, what is left, and how to continue.";

/**
 * Past a turn limit, a gated Turn gets this many failed answer calls before
 * it ends without an answer.
 */
export const MAX_FAILED_ANSWER_CALLS_PAST_LIMIT = 2;

/**
 * The wrap-up result in a gated Turn. Its answer tools still run, so it can
 * end with its progress.
 */
export const GATED_TURN_LIMIT_WRAP_UP_MESSAGE =
  "This Turn used its execution budget, so every other tool is disabled, also " +
  `in ${CODEMODE_TOOL_NAME} scripts. Call \`${REPLY_TOOL_NAME}\` now with what you ` +
  `finished, what is left, and how to continue, or \`${REPORT_BLOCKED_TOOL_NAME}\` ` +
  "when the work cannot continue.";

/**
 * Check tool calls against the turn limits for one slice.
 *
 * The first model step past a limit gets `wrap_up`: its tool calls are blocked
 * so the model replies with its progress. Any later step that calls tools gets
 * `stop`, which ends the turn. `wrappedUp` is true when an earlier slice of the
 * turn already wrapped up.
 */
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

/** Explain a terminal turn execution limit with actionable recovery guidance. */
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

/** User-facing reply for a thrown turn error. */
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
