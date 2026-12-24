import { describe, expect, it } from "vitest";
import {
  priceReplacement,
  replacementPays,
} from "@/chat/compaction/replacement-price";

const OPUS = "anthropic/claude-opus-5.5";

describe("history replacement price", () => {
  it.each([
    { calls: 8, pays: false },
    { calls: 12, pays: true },
  ])(
    "for a warm 188,608-token Opus history and a 42,528-token replacement, $calls calls pay: $pays",
    ({ calls, pays }) => {
      const price = priceReplacement({
        modelId: OPUS,
        rawTokens: 188_608,
        replacementTokens: 42_528,
        expectedCalls: calls,
        rawCacheWarm: true,
        workerMicroUsd: 30_000,
      });

      expect(replacementPays(price)).toBe(pays);
    },
  );

  it("prices a cold history at the cache write rate", () => {
    expect(
      priceReplacement({
        modelId: OPUS,
        rawTokens: 100_000,
        replacementTokens: 20_000,
        expectedCalls: 2,
        rawCacheWarm: false,
        workerMicroUsd: 0,
      }),
    ).toEqual({
      rawMicroUsd: 520_000,
      replacementMicroUsd: 104_000,
      savingsRatio: 0.8,
    });
  });
});
