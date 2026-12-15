import type { ThreadTurnFailureReason } from "@/threads/history";
import { getInterruptionMarker } from "@/chat/interruption-marker";
import { formatSentryEventReference } from "@/chat/sentry-links";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/gate";
import { findInErrorChain } from "@/chat/sandbox/errors";
import {
  createProviderError,
  findProviderError,
  getProviderErrorAttributes,
  getProviderErrorUserMessage,
} from "@/chat/services/provider-error";
import {
  isCutOffStopReason,
  type AgentRunResult,
} from "@/chat/services/turn-result";
import type { AppContext } from "@/app/context-types";

type TurnFailureEventName =
  | "agent.turn.provider_error"
  | "agent.turn.execution.failed";

type LogException = (
  error: unknown,
  eventName: TurnFailureEventName,
  attributes?: Record<string, unknown>,
) => string | undefined;

export function buildTurnFailureResponse(
  app: Pick<AppContext, "config">,
  eventId: string,
): string {
  return `I ran into an internal error while processing that. Reference: ${formatSentryEventReference(app, eventId)}.`;
}

export function requireTurnFailureEventId(
  eventId: string | undefined,
  eventName: string,
): string {
  if (!eventId) {
    throw new Error(`Sentry did not return an event ID for ${eventName}`);
  }
  return eventId;
}

function getExecutionFailureReason(reply: {
  diagnostics: {
    assistantMessageCount: number;
    errorMessage?: string | undefined;
    toolErrorCount: number;
  };
}): string {
  const errorMessage = reply.diagnostics.errorMessage?.trim();
  if (errorMessage) {
    return errorMessage;
  }
  if (reply.diagnostics.toolErrorCount > 0) {
    return `${reply.diagnostics.toolErrorCount} tool result error(s)`;
  }
  if (reply.diagnostics.assistantMessageCount > 0) {
    return "assistant returned no text";
  }
  return "empty assistant turn";
}

export function getTurnFailureReason(
  reply: AgentRunResult,
): ThreadTurnFailureReason | undefined {
  if (reply.diagnostics.outcome === "success") {
    return undefined;
  }
  if (reply.diagnostics.outcome === "provider_error") {
    return (
      findProviderError(reply.diagnostics.providerError)?.kind ?? "unknown"
    );
  }
  if (
    reply.diagnostics.usedPrimaryText &&
    isCutOffStopReason(reply.diagnostics.stopReason)
  ) {
    return "cut_off_output";
  }
  if (reply.diagnostics.toolErrorCount > 0) {
    return "tool_errors";
  }
  if (
    reply.diagnostics.usedPrimaryText &&
    reply.diagnostics.assistantMessageCount > 0
  ) {
    return "suppressed_output";
  }
  return "empty_output";
}

function getFailureCapture(reply: AgentRunResult): {
  attributes: Record<string, unknown>;
  body: string;
  error: unknown;
  eventName: TurnFailureEventName;
} {
  if (reply.diagnostics.outcome === "provider_error") {
    const providerError = findProviderError(reply.diagnostics.providerError);
    return {
      eventName: "agent.turn.provider_error",
      error:
        reply.diagnostics.providerError ??
        new Error(
          reply.diagnostics.errorMessage ??
            "Provider error without explicit message",
        ),
      attributes: providerError
        ? getProviderErrorAttributes(providerError)
        : {},
      body: "Agent turn failed with provider error",
    };
  }

  const failureReason = getExecutionFailureReason(reply);
  return {
    eventName: "agent.turn.execution.failed",
    error: new Error(`Agent turn execution failure: ${failureReason}`),
    attributes: {
      "app.ai.execution_failure_reason": failureReason,
    },
    body: "Agent turn completed with execution failure",
  };
}

export function getAgentTurnDiagnosticsAttributes(
  reply: AgentRunResult,
): Record<string, unknown> {
  return {
    "app.ai.outcome": reply.diagnostics.outcome,
    "app.ai.assistant_messages": reply.diagnostics.assistantMessageCount,
    "app.ai.tool_results": reply.diagnostics.toolResultCount,
    "app.ai.tool_error_results": reply.diagnostics.toolErrorCount,
    "app.ai.tool_call_count": reply.diagnostics.toolCalls.length,
    "app.ai.used_primary_text": reply.diagnostics.usedPrimaryText,
    ...(reply.diagnostics.reasoningLevel
      ? {
          "gen_ai.request.reasoning.level": reply.diagnostics.reasoningLevel,
        }
      : undefined),
    ...(reply.diagnostics.stopReason
      ? {
          "gen_ai.response.finish_reasons": [reply.diagnostics.stopReason],
        }
      : undefined),
    ...(reply.diagnostics.errorMessage &&
    reply.diagnostics.outcome !== "provider_error"
      ? { "exception.message": reply.diagnostics.errorMessage }
      : undefined),
  };
}

export function buildProviderFailureResponse(
  app: Pick<AppContext, "config">,
  error: unknown,
  eventId: string,
): string | undefined {
  const providerError = findProviderError(error);
  if (!providerError) {
    return undefined;
  }
  const actionReview = findInErrorChain(
    error,
    (candidate) => candidate instanceof ToolActionReviewUnavailableError,
  );
  const message = getProviderErrorUserMessage(
    providerError,
    actionReview ? { purpose: "action review" } : {},
  );
  return `${message} Reference: ${formatSentryEventReference(app, eventId)}.`;
}

export interface FinalizedTurnFailure {
  eventId?: string;
  failureReason?: ThreadTurnFailureReason;
  reply: AgentRunResult;
}

export function captureTurnFailure(
  result: AgentRunResult,
  logException: LogException,
): AgentRunResult {
  const failureReason = getTurnFailureReason(result);
  const capture = getFailureCapture(result);
  const eventId = requireTurnFailureEventId(
    logException(capture.error, capture.eventName, {
      ...getAgentTurnDiagnosticsAttributes(result),
      ...capture.attributes,
      ...(failureReason
        ? { "app.ai.failure_reason": failureReason }
        : undefined),
    }),
    capture.eventName,
  );
  return { ...result, diagnostics: { ...result.diagnostics, eventId } };
}

function runProviderError(
  reply: AgentRunResult,
  failureReason: ThreadTurnFailureReason | undefined,
): unknown {
  if (
    failureReason === "empty_output" &&
    reply.diagnostics.assistantMessageCount > 0 &&
    !reply.diagnostics.errorMessage
  ) {
    return createProviderError("The model returned an empty response.", {
      kind: "invalid_response",
      modelId: reply.diagnostics.modelId,
    });
  }
  return reply.diagnostics.providerError;
}

export function finalizeFailedTurnReplyWithEvent(
  app: Pick<AppContext, "config">,
  args: {
    reply: AgentRunResult;
  },
): FinalizedTurnFailure {
  if (args.reply.diagnostics.outcome === "success") {
    return { reply: args.reply };
  }

  const failureReason = getTurnFailureReason(args.reply);
  const eventId = args.reply.diagnostics.eventId;
  if (!eventId) {
    throw new Error("Failed agent run has no Sentry event ID");
  }

  const providerPartialText =
    args.reply.diagnostics.outcome === "provider_error" &&
    args.reply.diagnostics.assistantMessageCount > 0
      ? args.reply.text.trim()
      : "";
  const providerFailureText = buildProviderFailureResponse(
    app,
    runProviderError(args.reply, failureReason),
    eventId,
  );
  const text = providerPartialText
    ? [`${providerPartialText}${getInterruptionMarker()}`, providerFailureText]
        .filter(Boolean)
        .join("\n\n")
    : (providerFailureText ?? buildTurnFailureResponse(app, eventId));

  return {
    eventId,
    ...(failureReason ? { failureReason } : undefined),
    reply: { ...args.reply, text },
  };
}

export function finalizeFailedTurnReply(
  app: Pick<AppContext, "config">,
  args: Parameters<typeof finalizeFailedTurnReplyWithEvent>[1],
): AgentRunResult {
  return finalizeFailedTurnReplyWithEvent(app, args).reply;
}
