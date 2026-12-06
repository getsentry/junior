import {
  isRetryableAssistantError,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { PiMessage } from "@/chat/pi/messages";
import {
  createProviderError,
  isProviderRefusal,
  type ProviderError,
} from "@/chat/services/provider-error";
import {
  getPiMessageRole,
  trimTrailingAssistantMessages,
} from "@/chat/pi/transcript";

const MAX_PROVIDER_RETRIES = 3;
const MAX_PROVIDER_RETRY_DELAY_MS = 60_000;

/**
 * Apply Junior's retry budget to a retryable Pi assistant failure. The first
 * retry waits `firstDelayMs`, and each later one waits twice as long.
 */
export function nextProviderRetry(args: {
  attempt: number;
  firstDelayMs: number;
  failure?: AssistantMessage | undefined;
  messages: PiMessage[];
}):
  | {
      delayMs: number;
      messages: PiMessage[];
      providerError: ProviderError;
    }
  | undefined {
  const errorMessage = args.failure?.errorMessage;
  if (args.attempt >= MAX_PROVIDER_RETRIES || !args.failure || !errorMessage) {
    return undefined;
  }
  const backoffMs = args.firstDelayMs * 2 ** args.attempt;

  const providerError = createProviderError(errorMessage, {
    retryable: true,
  });
  // The SDK classifier does not recognize capacity messages. Junior's own
  // classification carries that signal so no dependency patch is needed.
  const hasRetrySignal =
    isRetryableAssistantError(args.failure) ||
    providerError.status === 408 ||
    providerError.kind === "capacity";
  if (!hasRetrySignal || !providerError.retryable) {
    return undefined;
  }
  const delayMs = Math.min(
    MAX_PROVIDER_RETRY_DELAY_MS,
    Math.max(backoffMs, providerError.retryAfterMs ?? 0),
  );

  const messages = trimTrailingAssistantMessages(args.messages);
  if (messages.length === args.messages.length) {
    return undefined;
  }

  const tailRole = getPiMessageRole(messages.at(-1));
  if (tailRole !== "user" && tailRole !== "toolResult") {
    return undefined;
  }

  return { delayMs, messages, providerError };
}

/**
 * Return the messages to send to the refusal fallback model, or undefined
 * when the failure is not a provider refusal or no fallback model is set.
 */
export function nextRefusalFallback(args: {
  failure?: AssistantMessage | undefined;
  fallbackModelId?: string | undefined;
  messages: PiMessage[];
}): { messages: PiMessage[]; modelId: string } | undefined {
  if (
    !args.fallbackModelId ||
    !args.failure ||
    args.failure.stopReason !== "error" ||
    !isProviderRefusal(args.failure)
  ) {
    return undefined;
  }

  const messages = trimTrailingAssistantMessages(args.messages);
  const tailRole = getPiMessageRole(messages.at(-1));
  if (
    messages.length === args.messages.length ||
    (tailRole !== "user" && tailRole !== "toolResult")
  ) {
    return undefined;
  }

  return { messages, modelId: args.fallbackModelId };
}
