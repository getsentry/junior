import { afterEach, describe, expect, it, vi } from "vitest";
import { readThreadDetail } from "@/threads/detail";
import { holdAtAutomatedTurnLimit } from "@/threads/automated-turn-limit";
import {
  pauseThreadDelivery,
  resumeThreadDelivery,
} from "@/threads/delivery-pause";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
} from "@/threads/web-input";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { juniorThreads } from "@/db/schema";
import { eq } from "drizzle-orm";
import { runTimerWatchHeartbeat } from "@/chat/events/timers";
import {
  countAutomatedTurn,
  getAutomatedTurnLimitState,
} from "@/chat/services/automated-turn-limit";
import { postAutomatedTurnLimitNotice } from "@/chat/slack/automated-turn-limit-notice";
import { createWatchTimerTool } from "@/chat/tools/watch-timer";
import { spawnChildAgent } from "../fixtures/child-agents";
import { stoppedThreadMessageTexts, webTestActor } from "../fixtures/thread";
import { createHarness, finishRun } from "../fixtures/thread-input";
import { context, execute } from "../fixtures/event-automations";
import { signedInViewer } from "../fixtures/user";
import { getCapturedSlackApiCalls } from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { useMainTurnEngine } from "../fixtures/main-turn-engine";

useMainTurnEngine();

const testApp = useAppContext();

describe("automated-turn limit", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("holds only the web root at the limit while its child keeps running", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const harness = await createHarness(testApp());
    try {
      const { threadStore, queue, runs, state } = harness;
      const work = { threadStore, queue, state };
      harness.onRun((run) => finishRun(testApp(), run));
      const viewer = await signedInViewer(testApp(), webTestActor.email);
      const actor = { ...webTestActor, userId: viewer.id };
      const { threadId } = await createAndEnqueueThread(
        testApp(),
        {
          actor,
          idempotencyKey: `root-at-limit:${harness.agentName}`,
          message: "Start a child.",
        },
        work,
      );
      await harness.drain(threadId);
      const { childThreadId } = await spawnChildAgent(testApp(), {
        ...work,
        idempotencyKey: `child-of-root-at-limit:${harness.agentName}`,
        parentThreadId: threadId,
      });
      await harness.drain(childThreadId);
      await harness.drain(threadId);
      const setTimer = async (id: string, afterMs: number, intent: string) =>
        await execute(
          createWatchTimerTool({ ...context(testApp()), threadId: id }),
          { after_ms: afterMs, intent },
          `${id}:${intent}`,
        );
      await setTimer(threadId, 60_000, "Check the root deploy.");
      await setTimer(threadId, 180_000, "Check the root deploy again.");
      await setTimer(childThreadId, 180_000, "Check the child deploy.");
      const limit = testApp().config.bot.automatedTurnLimit;
      while (
        (
          await countAutomatedTurn(testApp(), {
            threadId,
            limit,
            state,
          })
        ).automatedTurns <
        limit.maxTurns - 1
      );
      const readDetail = async (id: string) =>
        (await readThreadDetail(testApp(), id, { viewer }))!;

      const runsBefore = runs.length;
      clock.mockReturnValue(clock() + 60_000);
      await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
      clock.mockReturnValue(clock() + 120_000);
      await harness.drain(threadId);
      expect(runs).toHaveLength(runsBefore + 1);
      const detail = await readDetail(threadId);
      expect(detail.status).toBe("needs_input");
      await expect(
        getThreadStoppedAtMs(testApp(), threadId),
      ).resolves.toBeUndefined();
      expect(detail.events.map((event) => event.data)).toContainEqual(
        expect.objectContaining({
          type: "structured_event",
          presentation: expect.objectContaining({
            title: "Automatic updates paused",
            preview: `${limit.maxTurns} automated turns ran without a new message from you. Send a message to continue.`,
          }),
        }),
      );
      expect(
        getCapturedSlackApiCalls("chat.postMessage").filter((call) =>
          String(call.params["text"]).includes("paused automatic updates"),
        ),
      ).toEqual([]);

      await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
      clock.mockReturnValue(clock() + 120_000);
      await harness.drain(threadId);
      await harness.drain(childThreadId);
      await harness.drain(threadId);
      expect(runs.slice(runsBefore + 1).map((run) => run.threadId)).toEqual([
        childThreadId,
      ]);
      await expect(
        getThreadStoppedAtMs(testApp(), childThreadId),
      ).resolves.toBeUndefined();
      expect((await readDetail(childThreadId)).status).not.toBe("stopped");
      expect((await readDetail(threadId)).status).toBe("needs_input");
      expect(
        (await stoppedThreadMessageTexts(testApp(), threadId)).join("\n"),
      ).toContain("Check the root deploy again.");

      await appendAndEnqueueWebMessage(
        testApp(),
        {
          actor,
          threadId,
          idempotencyKey: `after-limit:${harness.agentName}`,
          message: "Keep watching.",
        },
        work,
      );
      await harness.drain(threadId);
      const personRun = runs.at(-1)!;
      expect(personRun.threadId).toBe(threadId);
      expect(JSON.stringify(personRun.instruction.inputs)).toContain(
        "Check the root deploy again.",
      );
      expect((await readDetail(threadId)).status).not.toBe("needs_input");
      await expect(
        getAutomatedTurnLimitState(testApp(), { threadId, state }),
      ).resolves.toMatchObject({ automatedTurns: 0 });
    } finally {
      await harness.close();
    }
  });

  it("renders the notice in the Slack thread unless the thread is detached", async () => {
    const threadId = "slack:C123:1700000000.100";
    await testApp().stores.threads.recordActivity({
      threadId,
      destination: {
        channelId: "C123",
        platform: "slack",
        teamId: "T123",
        threadTs: "1700000000.100",
      },
      nowMs: Date.parse("2026-08-12T17:00:00.000Z"),
      source: "slack",
      title: "Watched pull request",
      visibility: "private",
    });
    await pauseThreadDelivery(testApp(), threadId);

    const { maxTurns } = testApp().config.bot.automatedTurnLimit;
    const reached = { automatedTurns: maxTurns, reached: true };
    const notice = await holdAtAutomatedTurnLimit({
      app: testApp(),
      threadId,
      turnId: "turn-1",
      update: reached,
    });
    expect(notice).toEqual({ childAgent: false, maxTurns });
    const storedStatus = async () =>
      (
        await testApp()
          .sql.db()
          .select({ status: juniorThreads.status })
          .from(juniorThreads)
          .where(eq(juniorThreads.threadId, threadId))
      )[0]?.status;
    await expect(storedStatus()).resolves.toBe("needs_input");
    await setThreadStatus(testApp().sql.db(), [threadId], {
      status: "working",
    });
    await expect(storedStatus()).resolves.toBe("working");
    await setThreadStatus(testApp().sql.db(), [threadId], {
      status: "idle",
    });
    await expect(storedStatus()).resolves.toBe("needs_input");
    await postAutomatedTurnLimitNotice(testApp(), {
      threadId,
      notice: notice!,
    });
    await expect(
      getThreadStoppedAtMs(testApp(), threadId),
    ).resolves.toBeUndefined();
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([]);

    await resumeThreadDelivery(testApp(), threadId);
    await postAutomatedTurnLimitNotice(testApp(), {
      threadId,
      notice: notice!,
    });
    expect(
      getCapturedSlackApiCalls("chat.postMessage")[0]?.params,
    ).toMatchObject({
      channel: "C123",
      text: expect.stringContaining(
        `I paused automatic updates after ${maxTurns} automated turns without a new message from you.`,
      ),
      thread_ts: "1700000000.100",
    });
  });
});
