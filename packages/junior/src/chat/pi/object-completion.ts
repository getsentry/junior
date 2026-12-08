import type { Usage } from "@earendil-works/pi-ai";
import type { LanguageModelUsage, NoObjectGeneratedError } from "ai";
import { extractGenAiUsageAttributes } from "@/chat/logging";

/**
 * Output tokens added on top of the object size that a caller asks for.
 * Reasoning models spend output tokens before they write the object, and the
 * provider counts both against one `maxOutputTokens` limit. With Guardian's
 * 2,000-token assessment, this keeps the 8,000 limit its evals pass at.
 */
const STRUCTURED_OUTPUT_REASONING_TOKENS = 6_000;

/**
 * Output token limit for an object of `objectTokens`, with room for reasoning.
 * It never exceeds the model's own output limit, which providers enforce.
 */
export function structuredOutputTokenLimit(
  objectTokens: number | undefined,
  modelMaxTokens: number | undefined,
): number | undefined {
  if (objectTokens === undefined) return undefined;
  const limit = objectTokens + STRUCTURED_OUTPUT_REASONING_TOKENS;
  return modelMaxTokens !== undefined ? Math.min(limit, modelMaxTokens) : limit;
}

type PiUsageCounts = Partial<
  Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite" | "reasoning">
>;

/**
 * AI SDK usage in Pi's usage fields, so a side call reports the same token
 * attributes as the agent loop. AI SDK `inputTokens` includes cached tokens;
 * Pi `input` does not. Counts that the provider did not report stay unset.
 */
export function languageModelPiUsage(
  usage: LanguageModelUsage | undefined,
): PiUsageCounts {
  const cacheRead = usage?.inputTokenDetails?.cacheReadTokens;
  const cacheWrite = usage?.inputTokenDetails?.cacheWriteTokens;
  const input =
    usage?.inputTokenDetails?.noCacheTokens ??
    (usage?.inputTokens === undefined
      ? undefined
      : Math.max(0, usage.inputTokens - (cacheRead ?? 0) - (cacheWrite ?? 0)));
  const counts: PiUsageCounts = {
    input,
    output: usage?.outputTokens,
    cacheRead,
    cacheWrite,
    reasoning: usage?.outputTokenDetails?.reasoningTokens,
  };
  return Object.fromEntries(
    Object.entries(counts).filter(([, value]) => value !== undefined),
  );
}

/** Span attributes for the finish reason and usage of one object completion. */
export function objectCompletionAttributes(
  finishReason: string | undefined,
  usage: LanguageModelUsage | undefined,
): Record<string, unknown> {
  return {
    ...(finishReason
      ? { "gen_ai.response.finish_reasons": [finishReason] }
      : undefined),
    ...extractGenAiUsageAttributes(languageModelPiUsage(usage)),
  };
}

/**
 * Keep only the fixed message and stack of a failed structured output. The SDK
 * error's `text` and its parse or validation cause hold the raw model output.
 * A `length` finish gets its own error, so a spent budget is not reported as a
 * malformed object.
 */
export function structuredOutputErrorCause(
  error: NoObjectGeneratedError,
): Error {
  const spentBudget = error.finishReason === "length";
  const cause = new Error(
    spentBudget
      ? "Structured output hit the output token limit"
      : error.message,
  );
  cause.name = spentBudget ? "StructuredOutputLengthError" : error.name;
  cause.stack = error.stack;
  return cause;
}
