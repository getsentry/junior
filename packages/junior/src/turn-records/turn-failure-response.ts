import { formatSentryEventReference } from "@/chat/sentry-links";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/errors";
import { findInErrorChain } from "@/chat/sandbox/errors";
import {
  findProviderError,
  getProviderErrorUserMessage,
} from "@/chat/pi/provider-error";
import type { BaseContext } from "@/base-context";

export function buildTurnFailureResponse(
  app: Pick<BaseContext, "config">,
  eventId: string,
): string {
  return `I ran into an internal error while processing that. Reference: ${formatSentryEventReference(app, eventId)}.`;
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
