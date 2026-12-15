import { calculateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { PiMessage } from "@/core/model/pi-messages";
import { hasCompactedThreadContext } from "@/chat/services/context-compaction-marker";
import { estimateMessagesTokens } from "@/chat/services/token-estimate";

function timestampOf(message: PiMessage): number | undefined {
  const timestamp: unknown = message.timestamp;
  return typeof timestamp === "number" ? timestamp : undefined;
}

function latestSummaryIndex(messages: PiMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" && hasCompactedThreadContext([message])) {
      return index;
    }
  }
  return -1;
}

function latestSummaryTimestamp(messages: PiMessage[]): number | undefined {
  const index = latestSummaryIndex(messages);
  return index < 0 ? undefined : timestampOf(messages[index]!);
}

function measuredInputTokens(message: PiMessage): number | undefined {
  if (message.role !== "assistant") return undefined;
  const { stopReason, usage } = message;
  if (!usage || stopReason === "aborted" || stopReason === "error") {
    return undefined;
  }
  const tokens =
    (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  return tokens > 0 ? tokens : undefined;
}

function lastAssistantUsage(
  messages: PiMessage[],
): { tokens: number; index: number } | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (
      message.role !== "assistant" ||
      message.stopReason === "aborted" ||
      message.stopReason === "error" ||
      !message.usage
    ) {
      continue;
    }
    const tokens = calculateContextTokens(message.usage);
    if (tokens > 0) return { tokens, index };
  }
  return undefined;
}

export function estimateHistoryTokens(
  messages: PiMessage[],
  modelId: string,
  requestOverheadTokens = 0,
): number {
  const usage = lastAssistantUsage(messages);
  const summaryAt = latestSummaryTimestamp(messages);
  const usageAt = usage ? timestampOf(messages[usage.index]!) : undefined;
  if (
    usage &&
    usageAt !== undefined &&
    (summaryAt === undefined || usageAt > summaryAt)
  ) {
    return (
      usage.tokens +
      estimateMessagesTokens(messages.slice(usage.index + 1), modelId)
    );
  }
  return estimateReplacementTokens(messages, modelId, requestOverheadTokens);
}

export function measuredReplacementTokens(
  messages: PiMessage[],
): number | undefined {
  const summaryIndex = latestSummaryIndex(messages);
  if (summaryIndex < 0) return undefined;
  const summaryAt = timestampOf(messages[summaryIndex]!);
  if (summaryAt === undefined) return undefined;
  for (const message of messages.slice(summaryIndex + 1)) {
    const timestamp = timestampOf(message);
    if (timestamp === undefined || timestamp <= summaryAt) {
      const role = message.role;
      if (role !== "user" && role !== "system") return undefined;
      continue;
    }
    const tokens = measuredInputTokens(message);
    if (tokens !== undefined) return tokens;
  }
  return undefined;
}

export function estimateReplacementTokens(
  messages: PiMessage[],
  modelId: string,
  requestOverheadTokens = 0,
): number {
  return requestOverheadTokens + estimateMessagesTokens(messages, modelId);
}
