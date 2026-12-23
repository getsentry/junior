import type { ThreadTurnFailureReason } from "@/threads/history";
import { getInterruptionMarker } from "@/chat/interruption-marker";
import { formatSentryEventReference } from "@/chat/sentry-links";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/errors";
import { findInErrorChain } from "@/chat/sandbox/errors";
import {
  createProviderError,
  findProviderError,
  getProviderErrorUserMessage,
} from "@/chat/services/provider-error";
import {
  isCutOffStopReason,
  type AgentRunResult,
} from "@/chat/services/turn-result";
import type { BaseContext } from "@/base-context";

export function buildTurnFailureResponse(
  app: Pick<BaseContext, "config">,
  eventId: string,
): string {
  return `I ran into an internal error while processing that. Reference: ${formatSentryEventReference(app, eventId)}.`;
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

export function buildProviderFailureResponse(
  app: Pick<BaseContext, "config">,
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

function finalizeFailedTurnReplyWithEvent(
  app: Pick<BaseContext, "config">,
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
  app: Pick<BaseContext, "config">,
  args: Parameters<typeof finalizeFailedTurnReplyWithEvent>[1],
): AgentRunResult {
  return finalizeFailedTurnReplyWithEvent(app, args).reply;
}
