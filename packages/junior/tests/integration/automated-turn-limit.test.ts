import { afterEach, describe, expect, it, vi } from "vitest";
import { readConversationDetail } from "@/api/conversations/detail";
import { holdAtAutomatedTurnLimit } from "@/chat/conversations/automated-turn-limit";
import {
  pauseConversationDelivery,
  resumeConversationDelivery,
} from "@/chat/conversations/delivery-pause";
import { getConversationStoppedAtMs } from "@/chat/conversations/stop-state";
import { loadTurnConversationNotes } from "@/chat/conversations/notes";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueConversation,
} from "@/chat/conversations/web-input";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { juniorConversations } from "@/db/schema";
import { eq } from "drizzle-orm";
import { runTimerWatchHeartbeat } from "@/chat/events/timers";
import {
  countAutomatedTurn,
  getAutomatedTurnLimitState,
} from "@/chat/services/automated-turn-limit";
import { postAutomatedTurnLimitNotice } from "@/chat/slack/automated-turn-limit-notice";
import { createWatchTimerTool } from "@/chat/tools/watch-timer";
import { spawnChildAgent } from "../fixtures/child-agents";
import { heldInputNoteTexts, webTestActor } from "../fixtures/conversation";
import { createHarness, finishRun } from "../fixtures/thread-input";
import { context, execute } from "../fixtures/event-automations";
import { signedInViewer } from "../fixtures/user";
import { getCapturedSlackApiCalls } from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("automated-turn limit", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("holds only the web root at the limit while its child keeps running", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const harness = await createHarness(testApp());
    try {
      const { conversationStore, queue, runs, state } = harness;
      const work = { conversationStore, queue, state };
      harness.onRun((run) => finishRun(testApp(), run));
      const viewer = await signedInViewer(testApp(), webTestActor.email);
      const actor = { ...webTestActor, userId: viewer.id };
      const { conversationId } = await createAndEnqueueConversation(
        testApp(),
        {
          actor,
          idempotencyKey: `root-at-limit:${harness.agentName}`,
          message: "Start a child.",
        },
        work,
      );
      await harness.drain(conversationId);
      const { childConversationId } = await spawnChildAgent(testApp(), {
        ...work,
        idempotencyKey: `child-of-root-at-limit:${harness.agentName}`,
        parentConversationId: conversationId,
      });
      await harness.drain(childConversationId);
      await harness.drain(conversationId);
      const setTimer = async (id: string, afterMs: number, intent: string) =>
        await execute(
          createWatchTimerTool({ ...context(testApp()), conversationId: id }),
          { after_ms: afterMs, intent },
          `${id}:${intent}`,
        );
      await setTimer(conversationId, 60_000, "Check the root deploy.");
      await setTimer(conversationId, 180_000, "Check the root deploy again.");
      await setTimer(childConversationId, 180_000, "Check the child deploy.");
      const maxTurns = testApp().config.bot.maxConsecutiveAutomatedTurns;
      // Earlier automated Turns leave the root one Turn below the limit.
      while (
        (
          await countAutomatedTurn(testApp(), {
            conversationId,
            maxTurns,
            state,
          })
        ).consecutiveAutomatedTurns <
        maxTurns - 1
      );
      const readDetail = async (id: string) =>
        (await readConversationDetail(testApp(), id, { viewer }))!;

      // The root's timer Turn reaches the limit.
      const runsBefore = runs.length;
      clock.mockReturnValue(clock() + 60_000);
      await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
      clock.mockReturnValue(clock() + 120_000);
      await harness.drain(conversationId);
      expect(runs).toHaveLength(runsBefore + 1);
      const detail = await readDetail(conversationId);
      expect(detail.status).toBe("needs_input");
      await expect(
        getConversationStoppedAtMs(testApp(), conversationId),
      ).resolves.toBeUndefined();
      // The dashboard shows the notice. A web root has no Slack thread.
      expect(detail.events.map((event) => event.data)).toContainEqual(
        expect.objectContaining({
          type: "structured_event",
          presentation: expect.objectContaining({
            title: "Automatic updates paused",
            preview: `${maxTurns} automated turns ran without a new message from you. Send a message to continue.`,
          }),
        }),
      );
      expect(
        getCapturedSlackApiCalls("chat.postMessage").filter((call) =>
          String(call.params["text"]).includes("paused automatic updates"),
        ),
      ).toEqual([]);

      // The root holds its next timer. The child's own timer runs a Turn,
      // and its result to the root is held too.
      await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
      clock.mockReturnValue(clock() + 120_000);
      await harness.drain(conversationId);
      await harness.drain(childConversationId);
      await harness.drain(conversationId);
      expect(
        runs.slice(runsBefore + 1).map((run) => run.conversationId),
      ).toEqual([childConversationId]);
      await expect(
        getConversationStoppedAtMs(testApp(), childConversationId),
      ).resolves.toBeUndefined();
      expect((await readDetail(childConversationId)).status).not.toBe(
        "stopped",
      );
      expect((await readDetail(conversationId)).status).toBe("needs_input");
      expect(
        (await heldInputNoteTexts(testApp(), conversationId)).join("\n"),
      ).toContain("Check the root deploy again.");

      // A person's message ends the hold. Its Turn reads the held input,
      // and the count starts again.
      await appendAndEnqueueWebMessage(
        testApp(),
        {
          actor,
          conversationId,
          idempotencyKey: `after-limit:${harness.agentName}`,
          message: "Keep watching.",
        },
        work,
      );
      await harness.drain(conversationId);
      const personRun = runs.at(-1)!;
      expect(personRun.conversationId).toBe(conversationId);
      await expect(
        loadTurnConversationNotes(testApp(), {
          conversationId,
          turnId: personRun.turnId,
        }),
      ).resolves.toEqual(
        expect.arrayContaining([
          expect.stringContaining("Check the root deploy again."),
        ]),
      );
      expect((await readDetail(conversationId)).status).not.toBe("needs_input");
      await expect(
        getAutomatedTurnLimitState(testApp(), { conversationId, state }),
      ).resolves.toMatchObject({ consecutiveAutomatedTurns: 0 });
    } finally {
      await harness.close();
    }
  });

  it("renders the notice in the Slack thread unless the thread is detached", async () => {
    const conversationId = "slack:C123:1700000000.100";
    await testApp().stores.conversations.recordActivity({
      conversationId,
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
    await pauseConversationDelivery(testApp(), conversationId);

    const reached = { consecutiveAutomatedTurns: 3, reached: true };
    const notice = await holdAtAutomatedTurnLimit({
      app: testApp(),
      conversationId,
      maxTurns: 3,
      turnId: "turn-1",
      update: reached,
    });
    expect(notice).toEqual({ childAgent: false, maxTurns: 3 });
    // While the hold lasts, `working` still wins and a later status reads
    // `needs_input`.
    const storedStatus = async () =>
      (
        await testApp()
          .sql.db()
          .select({ status: juniorConversations.status })
          .from(juniorConversations)
          .where(eq(juniorConversations.conversationId, conversationId))
      )[0]?.status;
    await expect(storedStatus()).resolves.toBe("needs_input");
    await setConversationStatus(testApp().sql.db(), [conversationId], {
      status: "working",
    });
    await expect(storedStatus()).resolves.toBe("working");
    await setConversationStatus(testApp().sql.db(), [conversationId], {
      status: "idle",
    });
    await expect(storedStatus()).resolves.toBe("needs_input");
    await postAutomatedTurnLimitNotice(testApp(), {
      conversationId,
      notice: notice!,
    });
    await expect(
      getConversationStoppedAtMs(testApp(), conversationId),
    ).resolves.toBeUndefined();
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([]);

    await resumeConversationDelivery(testApp(), conversationId);
    await postAutomatedTurnLimitNotice(testApp(), {
      conversationId,
      notice: notice!,
    });
    expect(
      getCapturedSlackApiCalls("chat.postMessage")[0]?.params,
    ).toMatchObject({
      channel: "C123",
      text: expect.stringContaining(
        "I paused automatic updates after 3 automated turns without a new message from you.",
      ),
      thread_ts: "1700000000.100",
    });
  });
});
