import { createJudge, type JsonValue } from "vitest-evals";

/** Output of a harness that checks its own result against the case. */
export interface CheckedOutput extends Record<string, JsonValue> {
  /** Each way the result differs from the case. Empty when it matches. */
  problems: string[];
}

/**
 * Fails a case whose harness found problems in its result. A harness returns
 * a wrong result instead of throwing it, so the eval report counts the case
 * as failed with its output and usage, not as an error.
 */
export function expectedResultJudge<TInput, TOutput extends CheckedOutput>() {
  return createJudge<TInput, TOutput>(
    "ExpectedResultJudge",
    async ({ output }) => ({
      score: output.problems.length === 0 ? 1 : 0,
      metadata: {
        rationale: output.problems.join("; ") || "Matches the case",
      },
    }),
  );
}
