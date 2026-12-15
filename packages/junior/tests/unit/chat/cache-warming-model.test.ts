import { describe, expect, it } from "vitest";
import {
  CHILD_WAIT_IDLE_HORIZON_MS,
  chooseIdleCompaction,
  decideWarmup as decideWarmupAt,
  IDLE_HORIZON_MS,
  type IdleCompactionChoiceInput,
  NO_REPLY_GAP_MS,
  parentGapSegment,
  timerFloorMaxDueIdleMs,
  type WarmupDecisionInput,
  warmupFailureCountsAsMiss,
} from "@/chat/cache-warming/model";
import { createProviderError } from "@/chat/services/provider-error";

const MINUTE = 60_000;
const prices = {
  cacheReadPrice: 0.2,
  cacheWritePrice: 5,
  cacheTtlMs: 5 * MINUTE,
};

function gaps(count: number, gapMs: number): number[] {
  return Array.from({ length: count }, () => gapMs);
}

const decideWarmup = (
  input: Omit<WarmupDecisionInput, "cacheExpiryIdleMs" | "idleHorizonMs"> &
    Partial<Pick<WarmupDecisionInput, "cacheExpiryIdleMs" | "idleHorizonMs">>,
) =>
  decideWarmupAt({
    cacheExpiryIdleMs: input.idleMs + MINUTE,
    idleHorizonMs: IDLE_HORIZON_MS,
    ...input,
  });

describe("decideWarmup", () => {
  it("warms when people usually reply within the next cache TTL", () => {
    const decision = decideWarmup({
      ...prices,
      conversationGapsMs: [],
      globalGapsMs: [...gaps(80, 7 * MINUTE), ...gaps(20, 3 * 60 * MINUTE)],
      idleMs: 4 * MINUTE,
      prefixTokens: 200_000,
    });

    expect(decision).toMatchObject({ warm: true, reason: "warm" });
    expect(decision.returnProbability).toBeGreaterThan(decision.threshold);
  });

  it("stops when the conversation's own replies come much later", () => {
    const decision = decideWarmup({
      ...prices,
      conversationGapsMs: gaps(100, 3 * 60 * MINUTE),
      globalGapsMs: gaps(100, 7 * MINUTE),
      idleMs: 4 * MINUTE,
      prefixTokens: 200_000,
    });

    expect(decision).toMatchObject({ warm: false, reason: "unlikely_return" });
  });

  it("gives a conversation's own gaps their share next to a large global list", () => {
    const returnProbability = (ownGaps: number) =>
      decideWarmup({
        ...prices,
        conversationGapsMs: gaps(ownGaps, 3 * 60 * MINUTE),
        globalGapsMs: gaps(2_000, 5 * MINUTE),
        idleMs: 4 * MINUTE,
        prefixTokens: 200_000,
      }).returnProbability;

    expect(returnProbability(20)).toBeCloseTo(0.8);
    expect(returnProbability(50)).toBeCloseTo(0.5);
  });

  it("counts idle periods with no reply and stops at the idle horizon", () => {
    const input = {
      ...prices,
      conversationGapsMs: [],
      prefixTokens: 200_000,
    };
    expect(
      decideWarmup({
        ...input,
        globalGapsMs: [...gaps(3, 7 * MINUTE), ...gaps(97, NO_REPLY_GAP_MS)],
        idleMs: 4 * MINUTE,
      }),
    ).toMatchObject({ warm: false, reason: "unlikely_return" });
    expect(
      decideWarmup({
        ...input,
        globalGapsMs: gaps(100, 7 * MINUTE),
        idleMs: 4 * MINUTE,
      }),
    ).toMatchObject({ warm: true });
    expect(
      decideWarmup({
        ...input,
        globalGapsMs: gaps(100, 56 * MINUTE),
        idleMs: 55 * MINUTE,
      }),
    ).toMatchObject({ warm: false, reason: "horizon" });
  });

  it("warms past the default horizon only within a longer idle horizon", () => {
    const input = {
      ...prices,
      conversationGapsMs: [],
      globalGapsMs: [...gaps(50, 70 * MINUTE), ...gaps(50, NO_REPLY_GAP_MS)],
      prefixTokens: 200_000,
      idleHorizonMs: CHILD_WAIT_IDLE_HORIZON_MS,
    };

    expect(
      decideWarmup({
        ...input,
        idleMs: 50 * MINUTE,
        idleHorizonMs: IDLE_HORIZON_MS,
      }),
    ).toMatchObject({ warm: false, reason: "unlikely_return" });
    expect(decideWarmup({ ...input, idleMs: 50 * MINUTE })).toMatchObject({
      warm: true,
    });
    expect(decideWarmup({ ...input, idleMs: 60 * MINUTE })).toMatchObject({
      warm: true,
    });
    expect(decideWarmup({ ...input, idleMs: 95 * MINUTE })).toMatchObject({
      warm: false,
      reason: "unlikely_return",
    });
    expect(
      decideWarmup({ ...input, idleMs: CHILD_WAIT_IDLE_HORIZON_MS }),
    ).toMatchObject({ warm: false, reason: "horizon" });
  });

  it("uses the cache TTL of the model", () => {
    const input = {
      ...prices,
      conversationGapsMs: [],
      prefixTokens: 200_000,
      globalGapsMs: [...gaps(30, 40 * MINUTE), ...gaps(70, NO_REPLY_GAP_MS)],
    };

    expect(decideWarmup({ ...input, idleMs: 4 * MINUTE })).toMatchObject({
      warm: false,
      reason: "unlikely_return",
    });
    const long = { ...input, cacheTtlMs: 30 * MINUTE };
    expect(decideWarmup({ ...long, idleMs: 28 * MINUTE })).toMatchObject({
      warm: true,
    });
    expect(decideWarmup({ ...long, idleMs: 50 * MINUTE })).toMatchObject({
      warm: false,
      reason: "unlikely_return",
    });
  });

  it("warms for returns a few TTLs away", () => {
    const decision = decideWarmup({
      ...prices,
      conversationGapsMs: [],
      globalGapsMs: gaps(100, 10 * MINUTE),
      idleMs: 4 * MINUTE,
      prefixTokens: 200_000,
    });

    expect(decision.returnProbability).toBe(0);
    expect(decision).toMatchObject({ warm: true, reason: "warm" });
  });

  it("gives no credit for returns that the current cache still covers", () => {
    const decision = decideWarmup({
      ...prices,
      conversationGapsMs: [],
      globalGapsMs: [...gaps(20, 4.5 * MINUTE), ...gaps(80, NO_REPLY_GAP_MS)],
      idleMs: 4.25 * MINUTE,
      cacheExpiryIdleMs: 5 * MINUTE,
      prefixTokens: 200_000,
    });

    expect(decision).toMatchObject({ warm: false, reason: "unlikely_return" });
  });

  it("counts warmups every TTL minus the margin in a plan", () => {
    const decision = decideWarmup({
      ...prices,
      conversationGapsMs: [],
      globalGapsMs: [...gaps(23, 20 * MINUTE), ...gaps(77, NO_REPLY_GAP_MS)],
      idleMs: 4 * MINUTE,
      prefixTokens: 200_000,
    });

    expect(decision).toMatchObject({ warm: false, reason: "unlikely_return" });
  });

  it("uses one threshold for each warmup and stops when returns get rare", () => {
    const input = {
      ...prices,
      conversationGapsMs: [],
      globalGapsMs: [...gaps(50, 6 * MINUTE), ...gaps(50, NO_REPLY_GAP_MS)],
      prefixTokens: 200_000,
    };

    const first = decideWarmup({ ...input, idleMs: 4 * MINUTE });
    expect(first).toMatchObject({ warm: true });
    expect(first.threshold).toBeCloseTo(0.22 / 4.8);
    const later = decideWarmup({ ...input, idleMs: 9 * MINUTE });
    expect(later).toMatchObject({ warm: false, reason: "unlikely_return" });
    expect(later.threshold).toBeCloseTo(first.threshold);
    expect(
      decideWarmup({
        ...input,
        idleMs: 4 * MINUTE,
        cacheReadPrice: 1,
        cacheWritePrice: 1,
      }),
    ).toMatchObject({ warm: false, reason: "no_savings" });
  });

  it("does not warm a small prefix or with too few observed gaps", () => {
    const input = {
      ...prices,
      conversationGapsMs: [],
      idleMs: 4 * MINUTE,
    };

    expect(
      decideWarmup({
        ...input,
        globalGapsMs: gaps(100, 7 * MINUTE),
        prefixTokens: 20_000,
      }),
    ).toMatchObject({ warm: false, reason: "prefix_too_small" });
    expect(
      decideWarmup({ ...input, globalGapsMs: [], prefixTokens: 200_000 }),
    ).toMatchObject({ warm: false, reason: "few_gaps" });
    expect(
      decideWarmup({
        ...input,
        globalGapsMs: [6 * MINUTE],
        prefixTokens: 200_000,
      }),
    ).toMatchObject({ warm: false, reason: "few_gaps" });
  });

  it("leans on the parent segment only while the segment is thin", () => {
    const input = {
      ...prices,
      conversationGapsMs: [],
      idleMs: 4 * MINUTE,
      prefixTokens: 200_000,
    };

    expect(
      decideWarmup({
        ...input,
        globalGapsMs: [6 * MINUTE],
        priorGapsMs: [gaps(100, 7 * MINUTE)],
      }),
    ).toMatchObject({ warm: true, reason: "warm", parentPrior: true });
    expect(
      decideWarmup({
        ...input,
        globalGapsMs: [6 * MINUTE],
        priorGapsMs: [gaps(5, 7 * MINUTE)],
      }),
    ).toMatchObject({ warm: false, reason: "few_gaps", parentPrior: true });
    const full = { ...input, globalGapsMs: gaps(20, 3 * 60 * MINUTE) };
    const withParent = decideWarmup({
      ...full,
      priorGapsMs: [gaps(100, 7 * MINUTE)],
    });
    expect(withParent).toMatchObject({
      warm: false,
      reason: "unlikely_return",
      parentPrior: false,
    });
    expect(withParent).toEqual(decideWarmup(full));
  });
  it("warms for a timer until its Turn reads the cache, and never warms less", () => {
    const timerDueIdleMs = 80 * MINUTE;
    const gapLists = [
      [],
      gaps(20, 7 * MINUTE),
      gaps(100, 3 * 60 * MINUTE),
      [...gaps(50, 7 * MINUTE), ...gaps(50, NO_REPLY_GAP_MS)],
    ];
    for (const globalGapsMs of gapLists) {
      for (let idleMs = 4 * MINUTE; idleMs < 90 * MINUTE; idleMs += MINUTE) {
        const input = {
          ...prices,
          conversationGapsMs: [],
          globalGapsMs,
          idleMs,
          prefixTokens: 200_000,
        };
        const withTimer = decideWarmup({ ...input, timerDueIdleMs });
        const expiresBeforeTurn = idleMs + MINUTE < timerDueIdleMs + 2 * MINUTE;
        expect(withTimer.warm).toBe(
          decideWarmup(input).warm || expiresBeforeTurn,
        );
      }
    }
  });
});

describe("timerFloorMaxDueIdleMs", () => {
  it("warms for a timer only while the warmups cost less than a miss", () => {
    expect(timerFloorMaxDueIdleMs(prices)).toBe(101 * MINUTE);
    expect(timerFloorMaxDueIdleMs({ ...prices, cacheReadPrice: 0.4 })).toBe(
      2_980_000,
    );
    expect(timerFloorMaxDueIdleMs({ ...prices, cacheReadPrice: 0 })).toBe(0);
  });
});

describe("parentGapSegment", () => {
  it("picks the none segment with the same Actor and Turn depth", () => {
    const turn = { userActor: true, endedTurns: 1 };

    expect(
      parentGapSegment({ ...turn, workState: "open", archived: false }),
    ).toBe("user:2-3:none");
    expect(
      parentGapSegment({ ...turn, workState: "done", archived: true }),
    ).toBe("user:2-3:none");
    expect(
      parentGapSegment({ ...turn, workState: "none", archived: true }),
    ).toBe("user:2-3:none");
    expect(
      parentGapSegment({ ...turn, workState: "none", archived: false }),
    ).toBeUndefined();
  });
});

describe("warmupFailureCountsAsMiss", () => {
  it("counts provider rejections but not retryable failures", () => {
    const overloaded = createProviderError(
      '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    );
    const rateLimited = createProviderError(
      '429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limited"}}',
    );
    const rejected = createProviderError(
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"Bad cache_control"}}',
    );

    expect(warmupFailureCountsAsMiss(overloaded)).toBe(false);
    expect(warmupFailureCountsAsMiss(rateLimited)).toBe(false);
    expect(warmupFailureCountsAsMiss(rejected)).toBe(true);
  });
});

describe("chooseIdleCompaction", () => {
  const slot = (
    globalGapsMs: number[],
    overrides: Partial<IdleCompactionChoiceInput> = {},
  ) =>
    chooseIdleCompaction({
      ...prices,
      conversationGapsMs: [],
      globalGapsMs,
      idleMs: 4.25 * MINUTE,
      cacheExpiryIdleMs: 5 * MINUTE,
      idleHorizonMs: IDLE_HORIZON_MS,
      prefixTokens: 360_000,
      compactedTokens: 120_000,
      canWarm: true,
      prefixChanged: false,
      ...overrides,
    });

  it("compacts when the return comes after many warmups", () => {
    expect(slot(gaps(100, 30 * MINUTE)).choice).toBe("compact");
  });

  it("warms when a return before the next slot is likely", () => {
    expect(slot(gaps(100, 6 * MINUTE)).choice).toBe("warm");
  });

  it("stops when the return likely reads the current cache", () => {
    expect(slot(gaps(100, 4.5 * MINUTE)).choice).toBe("stop");
  });

  it("warms first and compacts at a later slot when half return quickly", () => {
    const mixed = [...gaps(50, 6 * MINUTE), ...gaps(50, 40 * MINUTE)];

    expect(slot(mixed).choice).toBe("warm");
    expect(
      slot(mixed, { idleMs: 8.5 * MINUTE, cacheExpiryIdleMs: 9.25 * MINUTE })
        .choice,
    ).toBe("compact");
  });

  it("never warms a slot that cannot send a warmup", () => {
    const choice = slot(gaps(100, 6 * MINUTE), { canWarm: false });

    expect(choice.choice).toBe("compact");
    expect(choice.costs.warm).toBe(Infinity);
  });

  it("warms a slot that the timer floor covers", () => {
    const choice = slot(gaps(100, 30 * MINUTE), {
      timerDueIdleMs: 6 * MINUTE,
    });

    expect(choice.choice).toBe("warm");
  });

  it("prices a return before expiry as a write after a prompt change", () => {
    const inside = gaps(100, 4.5 * MINUTE);

    expect(slot(inside, { canWarm: false }).choice).toBe("stop");
    expect(slot(inside, { canWarm: false, prefixChanged: true }).choice).toBe(
      "compact",
    );
  });

  it("compacts when too few gaps show the return chances", () => {
    expect(slot(gaps(5, 6 * MINUTE)).choice).toBe("compact");
  });

  it("compacts when no return is left in the horizon", () => {
    expect(slot(gaps(100, NO_REPLY_GAP_MS)).choice).toBe("compact");
  });

  it("counts returns up to the longer horizon of a child agent wait", () => {
    const late = {
      idleMs: 56.25 * MINUTE,
      cacheExpiryIdleMs: 57 * MINUTE,
    };

    expect(slot(gaps(100, 58 * MINUTE), late).choice).toBe("compact");
    expect(
      slot(gaps(100, 58 * MINUTE), {
        ...late,
        idleHorizonMs: CHILD_WAIT_IDLE_HORIZON_MS,
      }).choice,
    ).toBe("warm");
  });
});
