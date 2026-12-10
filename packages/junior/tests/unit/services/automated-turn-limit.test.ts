import { describe, expect, it } from "vitest";
import {
  countAutomatedTurn,
  getAutomatedTurnLimitState,
  isAutomatedTurnSource,
  recordFinishedTurnForAutomatedLimit,
  resetAutomatedTurnLimit,
} from "@/chat/services/automated-turn-limit";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();
const HOUR_MS = 60 * 60_000;

describe("automated turn limit", () => {
  it("classifies automated sources", () => {
    expect(
      isAutomatedTurnSource({
        kind: "event",
        eventKey: "e",
        eventType: "x",
        identifier: "i",
        namespace: "n",
      }),
    ).toBe(true);
    expect(isAutomatedTurnSource({ kind: "event_automation" })).toBe(true);
    expect(
      isAutomatedTurnSource({
        kind: "slack",
        teamId: "T1",
        channelId: "C1",
        visibility: "public",
      }),
    ).toBe(false);
    expect(isAutomatedTurnSource(undefined)).toBe(false);
  });

  it("reports the limit from the Turn that reaches it", async () => {
    const conversationId = "slack:C1:1.0";

    for (let i = 0; i < 4; i += 1) {
      await expect(
        countAutomatedTurn(testApp(), {
          conversationId,
          maxTurns: 3,
          windowMs: HOUR_MS,
          nowMs: 1_000 + i,
        }),
      ).resolves.toEqual({
        consecutiveAutomatedTurns: i + 1,
        reached: i + 1 >= 3,
      });
    }
  });

  it("starts a new count when a Turn ends after its window", async () => {
    const conversationId = "slack:C1:window";
    const count = (nowMs: number) =>
      countAutomatedTurn(testApp(), {
        conversationId,
        maxTurns: 3,
        nowMs,
        windowMs: HOUR_MS,
      });

    // Steady work, two Turns an hour, never reaches the limit.
    await count(0);
    await expect(count(HOUR_MS / 2)).resolves.toEqual({
      consecutiveAutomatedTurns: 2,
      reached: false,
    });
    await expect(count(HOUR_MS)).resolves.toEqual({
      consecutiveAutomatedTurns: 1,
      reached: false,
    });
    // A burst in one window does.
    await count(HOUR_MS + 1);
    await expect(count(HOUR_MS + 2)).resolves.toEqual({
      consecutiveAutomatedTurns: 3,
      reached: true,
    });
  });

  it("keeps the count of a stored pause from before the stop rule", async () => {
    const conversationId = "slack:C1:old-pause";
    const state = testApp().state;
    await state.connect();
    await state.set(
      `junior:automated_turn_limit:v1:conversation:${conversationId}`,
      {
        consecutiveAutomatedTurns: 3,
        noticePostedAtMs: 1_000,
        paused: true,
        updatedAtMs: 1_000,
      },
    );

    await expect(
      countAutomatedTurn(testApp(), {
        conversationId,
        maxTurns: 3,
        windowMs: HOUR_MS,
        nowMs: 2_000,
      }),
    ).resolves.toEqual({ consecutiveAutomatedTurns: 4, reached: true });
  });

  it("resets after a user turn", async () => {
    const conversationId = "slack:C2:2.0";

    await countAutomatedTurn(testApp(), {
      conversationId,
      maxTurns: 2,
      windowMs: HOUR_MS,
      nowMs: 1,
    });

    await recordFinishedTurnForAutomatedLimit(testApp(), {
      conversationId,
      maxTurns: 2,
      windowMs: HOUR_MS,
      nowMs: 3,
      source: {
        kind: "slack",
        teamId: "T1",
        channelId: "C2",
        visibility: "public",
      },
    });

    await expect(
      getAutomatedTurnLimitState(testApp(), { conversationId, nowMs: 4 }),
    ).resolves.toEqual({ consecutiveAutomatedTurns: 0, updatedAtMs: 4 });
  });

  it("counts automated finishes on the conversation", async () => {
    const conversationId = "agent-dispatch:abc";

    await expect(
      recordFinishedTurnForAutomatedLimit(testApp(), {
        conversationId,
        maxTurns: 10,
        windowMs: HOUR_MS,
        nowMs: 10,
        source: { kind: "event_automation" },
      }),
    ).resolves.toEqual({ consecutiveAutomatedTurns: 1, reached: false });

    await expect(
      getAutomatedTurnLimitState(testApp(), { conversationId }),
    ).resolves.toMatchObject({ consecutiveAutomatedTurns: 1 });

    await resetAutomatedTurnLimit(testApp(), { conversationId });
  });

  it("counts event finishes on the conversation", async () => {
    const conversationId = "slack:C3:3.0";
    await expect(
      recordFinishedTurnForAutomatedLimit(testApp(), {
        conversationId,
        maxTurns: 10,
        windowMs: HOUR_MS,
        nowMs: 1,
        source: {
          kind: "event",
          eventKey: "e",
          eventType: "pull_request.opened",
          identifier: "getsentry/junior#1",
          namespace: "github",
        },
      }),
    ).resolves.toMatchObject({
      consecutiveAutomatedTurns: 1,
    });
    await expect(
      getAutomatedTurnLimitState(testApp(), { conversationId }),
    ).resolves.toMatchObject({ consecutiveAutomatedTurns: 1 });
  });

  it("keeps separate conversations independent", async () => {
    const first = "agent-dispatch:one";
    const second = "agent-dispatch:two";

    for (let i = 0; i < 3; i += 1) {
      await countAutomatedTurn(testApp(), {
        conversationId: first,
        maxTurns: 3,
        windowMs: HOUR_MS,
        nowMs: 1_000 + i,
      });
    }

    await expect(
      getAutomatedTurnLimitState(testApp(), { conversationId: first }),
    ).resolves.toMatchObject({ consecutiveAutomatedTurns: 3 });
    await expect(
      getAutomatedTurnLimitState(testApp(), {
        conversationId: second,
        nowMs: 2_001,
      }),
    ).resolves.toEqual({ consecutiveAutomatedTurns: 0, updatedAtMs: 2_001 });
  });
});
