import { createJudge, type JsonValue } from "vitest-evals";

export interface CheckedOutput extends Record<string, JsonValue> {
  problems: string[];
}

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
