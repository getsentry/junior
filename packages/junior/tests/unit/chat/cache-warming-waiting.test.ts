import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHILD_WAIT_IDLE_HORIZON_MS,
  IDLE_HORIZON_MS,
  NO_REPLY_GAP_MS,
} from "@/chat/cache-warming/model";
import { cancelWatch, createTimerWatch } from "@/chat/events/store";
import { mockTitleModel } from "../../fixtures/title-model";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import {
  MINUTE,
  threadId,
  context,
  timerThreadId,
  parentThreadId,
  endTurn,
  toolCall,
  startChildAgent,
  scheduledHorizon,
  scheduledWarmup,
  segmentGaps,
  runIdleWarmups,
  sentCacheWarmups,
  type QueuedApp,
} from "../../fixtures/cache-warming-idle";
import { useAppContext } from "../../fixtures/app-context";
import { useInProcessQueue } from "../../fixtures/in-process-queue";
import { useDatabase } from "../../fixtures/sql";
import { withQueue } from "../../fixtures/config";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
const testApp = (): QueuedApp => withQueue(baseApp(), queue());

describe("cache warming of idle periods that wait on other work", () => {
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const id of [threadId, timerThreadId, parentThreadId]) {
      await testApp().state.delete(`junior:cache_warming:conversation:${id}`);
    }
  });

  it("keeps warming past the horizon until a timer due within the floor fires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const state = testApp().state;
    mockTitleModel("", { cacheReadTokens: 60_000 });
    const timer = await createTimerWatch(testApp(), {
      threadId: timerThreadId,
      toolCallId: "timer-80",
      afterMs: 80 * MINUTE,
      intent: "Check the deploy.",
    });
    try {
      const sinceMs = Date.now();
      await endTurn(testApp(), true, timerThreadId);
      const warmups = await runIdleWarmups(testApp(), sinceMs);

      expect(warmups.at(-1)).toBeGreaterThan(IDLE_HORIZON_MS);
      expect(warmups.at(-1)! + 5 * MINUTE).toBeGreaterThan(82 * MINUTE);
      expect(warmups.at(-1)).toBeLessThan(82 * MINUTE);
      expect(
        await state.get(
          `junior:cache_warming:snapshot:${timerThreadId}:${scheduledWarmup(testApp()).generation}`,
        ),
      ).toBeNull();
      expect(await segmentGaps(testApp(), "user:1:none")).toEqual([
        NO_REPLY_GAP_MS,
      ]);
    } finally {
      await cancelWatch(testApp(), {
        threadId: timerThreadId,
        id: timer.id,
      });
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });

  it("warms an idle period with a timer due after the floor as without the timer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const state = testApp().state;
    mockTitleModel("", { cacheReadTokens: 60_000 });
    const warmupsAfterTurn = async () => {
      await state.delete(`junior:cache_warming:conversation:${timerThreadId}`);
      await state.delete("junior:cache_warming:gaps:user:1:none");
      for (let i = 0; i < 20; i++) {
        await state.appendToList(
          "junior:cache_warming:gaps:user:1:none",
          8 * MINUTE,
        );
      }
      const sinceMs = Date.now();
      await endTurn(testApp(), true, timerThreadId);
      return await runIdleWarmups(testApp(), sinceMs);
    };
    const withoutTimer = await warmupsAfterTurn();
    const timer = await createTimerWatch(testApp(), {
      threadId: timerThreadId,
      toolCallId: "timer-150",
      afterMs: 150 * MINUTE,
      intent: "Check the deploy.",
    });
    try {
      expect(withoutTimer.length).toBeGreaterThan(0);
      expect(await warmupsAfterTurn()).toEqual(withoutTimer);
    } finally {
      await cancelWatch(testApp(), {
        threadId: timerThreadId,
        id: timer.id,
      });
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });

  it("records the gap of an idle period that waits on a child agent or an Inbox item in the segment's child", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    const warmupRequests: unknown[] = [];
    mockTitleModel("", {
      cacheReadTokens: 60_000,
      onRequest: (request) => warmupRequests.push(request),
    });
    try {
      await startChildAgent(testApp());
      await endTurn(testApp(), true, parentThreadId);
      await runCacheWarmup(testApp(), scheduledWarmup(testApp()));
      expect(warmupRequests).toHaveLength(1);
      vi.setSystemTime(Date.now() + 2 * MINUTE);
      await endTurn(testApp(), true, parentThreadId);

      await endTurn(testApp(), true, threadId, {
        ...context,
        messages: [...context.messages, toolCall("askUserQuestion")],
      });
      vi.setSystemTime(Date.now() + 3 * MINUTE);
      await endTurn(testApp(), true, threadId);

      expect(await segmentGaps(testApp(), "user:1:none:child")).toEqual([
        2 * MINUTE,
      ]);
      expect(await segmentGaps(testApp(), "user:1:none:review")).toEqual([
        3 * MINUTE,
      ]);
      expect((await segmentGaps(testApp(), "user:1:none")).slice(20)).toEqual([
        2 * MINUTE,
        3 * MINUTE,
      ]);
      const threadGaps = (segment: string) =>
        state.getList<number>(
          `junior:cache_warming:gaps:conversation:${parentThreadId}:${segment}`,
        );
      expect(await threadGaps("user:1:none:child")).toEqual([2 * MINUTE]);
      expect(await threadGaps("user:1:none")).toEqual([]);
    } finally {
      for (const segment of [
        "user:1:none",
        "user:1:none:child",
        "user:1:none:review",
      ]) {
        await state.delete(`junior:cache_warming:gaps:${segment}`);
        for (const id of [threadId, parentThreadId]) {
          await state.delete(
            `junior:cache_warming:gaps:conversation:${id}:${segment}`,
          );
        }
      }
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });

  it("keeps warming a child agent wait past the default horizon while its returns pay", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none:child",
        70 * MINUTE,
      );
    }
    mockTitleModel("", { cacheReadTokens: 60_000 });
    try {
      await startChildAgent(testApp());
      const sinceMs = Date.now();
      await endTurn(testApp(), true, parentThreadId);
      const warmups = await runIdleWarmups(testApp(), sinceMs);

      expect(warmups.at(-1)).toBeGreaterThan(70 * MINUTE);
      expect(warmups.at(-1)).toBeLessThan(CHILD_WAIT_IDLE_HORIZON_MS);
      const horizon = scheduledHorizon(testApp());
      expect(horizon).toMatchObject({ step: 2 });
      const { delayMs } = sentCacheWarmups(testApp()).find(
        ({ message }) =>
          message.kind === "horizon" &&
          message.generation === horizon.generation &&
          message.step === 2,
      )!;
      expect(delayMs).toBeLessThanOrEqual(IDLE_HORIZON_MS);

      vi.setSystemTime(sinceMs + 100 * MINUTE);
      await endTurn(testApp(), true, parentThreadId);
      await runCacheWarmup(testApp(), horizon);
      expect(
        (await segmentGaps(testApp(), "user:1:none:child")).slice(20),
      ).toEqual([100 * MINUTE]);
      expect(await segmentGaps(testApp(), "user:1:none")).toEqual([
        NO_REPLY_GAP_MS,
      ]);
    } finally {
      for (const segment of ["user:1:none", "user:1:none:child"]) {
        await state.delete(`junior:cache_warming:gaps:${segment}`);
        await state.delete(
          `junior:cache_warming:gaps:conversation:${parentThreadId}:${segment}`,
        );
      }
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });
});
