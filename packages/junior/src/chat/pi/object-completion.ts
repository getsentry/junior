import type { Usage } from "@earendil-works/pi-ai";
import type { LanguageModelUsage, NoObjectGeneratedError } from "ai";

const STRUCTURED_OUTPUT_REASONING_TOKENS = 6_000;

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

export function structuredOutputLengthError(): Error {
  const error = new Error("Structured output hit the output token limit");
  error.name = "StructuredOutputLengthError";
  return error;
}

export function structuredOutputErrorCause(
  error: NoObjectGeneratedError,
): Error {
  const spentBudget = error.finishReason === "length";
  const cause = spentBudget
    ? structuredOutputLengthError()
    : new Error(error.message);
  if (!spentBudget) cause.name = error.name;
  cause.stack = error.stack;
  return cause;
}
