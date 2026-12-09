import { describe, expect, it } from "vitest";
import * as z from "zod";
import { checkedReplacement } from "@/turn-steps/compaction";

const replacement = {
  createdAtMs: 1,
  data: {
    type: "compaction" as const,
    modelId: "anthropic/claude-opus-5.5",
    summary: "The person asked for the deploy checksum.",
    costUsd: 0.01,
    details: {
      reason: "capacity" as const,
      estimatedInputTokens: 100,
      triggerTokens: 90,
      inputLimitTokens: 95,
      inputMessageCount: 4,
      retainedMessageCount: 1,
      summaryChars: 41,
    },
    replacementHistory: [
      {
        item: {
          type: "user_message" as const,
          content: [{ type: "text", text: "Summary." }],
          timestamp: 1,
          provenance: { authority: "context" },
        },
      },
    ],
  },
};

describe("checkedReplacement", () => {
  it("gives core a valid compaction row", () => {
    expect(checkedReplacement({ replacement })).toEqual({ replacement });
  });

  // Core stores these fields without reading them, so only the host's check
  // keeps a bad row out of the History.
  it.each([
    ["an empty summary", { summary: "" }],
    ["a negative cost", { costUsd: -1 }],
    ["an empty model id", { modelId: "" }],
    ["an unknown field", { reason: "capacity" }],
  ])("rejects a row with %s", (_name, change) => {
    expect(() =>
      checkedReplacement({
        replacement: {
          ...replacement,
          data: { ...replacement.data, ...change },
        },
      } as never),
    ).toThrow(z.ZodError);
  });
});
