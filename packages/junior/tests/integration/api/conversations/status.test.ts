import { createWebSource } from "@sentry/junior-plugin-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordAuthorizationCompleted,
  recordAuthorizationRequested,
} from "@/chat/conversations/projection";
import { resumeConversationTree } from "@/chat/conversations/stop-state";
import { createTurnLifecycle } from "@/chat/conversations/turn-lifecycle";
import { recoverConversationWork } from "@/chat/task-execution/heartbeat";
import {
  CONVERSATION_WORK_LEASE_TTL_MS,
  CONVERSATION_WORK_MAX_RETRIES,
  CONVERSATION_WORK_STALE_ENQUEUE_MS,
} from "@/chat/task-execution/state";
import {
  checkInConversationWork,
  startConversationWork,
} from "@/chat/task-execution/store";
import { runNextPausedTurn } from "@/chat/task-execution/paused-turn";
import {
  recordTurnSummary,
  upsertTurnRecord,
} from "@/chat/task-execution/turn-cursor";
import { createPausedTurns } from "@/chat/task-execution/turn-wake";
import { getAppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { neverRunAgentRunner } from "../../../fixtures/agent-runner";
import {
  SLACK_VIEWER,
  ACTION_ITEM,
  failingAgentRunner,
  detailPath,
  createStatusFixture,
  recordSlackRoot,
  addItem,
} from "../../../fixtures/conversation-status";
import {
  recordTurnCompletion,
  recordTurnStart,
} from "../../../fixtures/turn-start";

describe("conversation status", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("is working while input waits, then failed when its Turn fails", async () => {
    const fixture = await createStatusFixture(
      getAppContext(),
      failingAgentRunner,
    );
    const conversationId = await fixture.start("stored-failed");
    await expect(fixture.status(conversationId)).resolves.toBe("working");
    await fixture.drain();
    await expect(fixture.status(conversationId)).resolves.toBe("failed");
  });

  it("is failed when its work stops after its worker is lost each time", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await fixture.start("stored-lost-worker");
    for (let retry = 1; retry <= CONVERSATION_WORK_MAX_RETRIES; retry += 1) {
      const acquiredAtMs = Date.now() + retry * 100_000;
      await startConversationWork(getAppContext(), {
        conversationId,
        nowMs: acquiredAtMs,
        state: fixture.state,
      });
      await recoverConversationWork(
        {
          config: getAppContext().config,
          state: fixture.state,
          stores: getAppContext().stores,
        },
        {
          nowMs: acquiredAtMs + CONVERSATION_WORK_LEASE_TTL_MS,
          queue: fixture.queue,
        },
      );
    }
    await expect(fixture.status(conversationId)).resolves.toBe("failed");
  });

  it("is failed when the heartbeat finds its work record gone", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await fixture.start("stored-lost-record");
    // The record expired. Its active index entry outlives it.
    await fixture.state.delete(`junior:conversation:v2:${conversationId}`);
    const recover = async () =>
      await recoverConversationWork(
        { ...getAppContext(), state: fixture.state },
        {
          // The first heartbeat that sees the entry as stale.
          nowMs: Date.now() + CONVERSATION_WORK_STALE_ENQUEUE_MS + 1,
          queue: fixture.queue,
        },
      );
    // A failed write keeps the entry, so the next heartbeat tries again.
    vi.spyOn(
      fixture.conversationStore,
      "failLostExecution",
    ).mockRejectedValueOnce(new Error("database unavailable"));
    await recover();
    await expect(fixture.status(conversationId)).resolves.toBe("working");
    await recover();
    await expect(fixture.status(conversationId)).resolves.toBe("failed");
  });

  it("stays done when its worker checks in after its Turn ends", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await fixture.start("stored-check-in");
    const work = await startConversationWork(getAppContext(), {
      conversationId,
      state: fixture.state,
    });
    if (work.status !== "acquired") throw new Error("Expected the lease");
    await recordTurnStart(getAppContext(), conversationId, "stored-check-in");
    await recordTurnSummary(getAppContext(), {
      conversationId,
      sliceId: 1,
      state: "completed",
      turnId: "stored-check-in",
    });
    await recordTurnCompletion(
      getAppContext(),
      conversationId,
      "stored-check-in",
    );
    await checkInConversationWork({
      conversationId,
      leaseToken: work.leaseToken,
      state: fixture.state,
    });
    await expect(fixture.status(conversationId)).resolves.toBe("done");
  });

  it("is failed when a paused Turn cannot resume", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000200",
    );
    await recordTurnStart(getAppContext(), conversationId, "stored-paused");
    // A timeout pause of the first slice has no resume metadata.
    await upsertTurnRecord(getAppContext(), {
      source: createWebSource(conversationId),
      conversationId,
      turnId: "stored-paused",
      sliceId: 1,
      state: "paused",
      resumeReason: "timeout",
      piMessages: [],
    });
    await runNextPausedTurn(conversationId, {
      agentRunner: neverRunAgentRunner(),
      app: getAppContext(),
      pausedTurns: createPausedTurns(getAppContext(), { queue: fixture.queue }),
      sendPluginTask: createVercelPluginTaskSender(getAppContext()),
    });
    await expect(fixture.status(conversationId)).resolves.toBe("failed");
  });

  it("is stopped after a stop, until new work ends it", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await fixture.start("stored-stopped");
    const stopped = await fixture.request(
      `${detailPath(conversationId)}/stop`,
      { method: "POST" },
    );
    expect(stopped.status).toBe(200);
    await expect(fixture.status(conversationId)).resolves.toBe("stopped");
    // New work ends the stop. The next Turn, not the resume, sets working.
    await resumeConversationTree(
      getAppContext(),
      conversationId,
      Date.now() + 1000,
    );
    await expect(fixture.status(conversationId)).resolves.toBe("idle");
  });

  it("is done after a result, idle after a blocked one, unchanged after a cancelled one, and needs input on a sign-in", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000160",
    );
    await expect(fixture.status(conversationId)).resolves.toBe("idle");
    await recordTurnStart(getAppContext(), conversationId, "stored-result");
    await recordTurnCompletion(
      getAppContext(),
      conversationId,
      "stored-result",
    );
    await expect(fixture.status(conversationId)).resolves.toBe("done");

    await recordTurnStart(getAppContext(), conversationId, "stored-blocked");
    await createTurnLifecycle(getAppContext()).complete({
      conversationId,
      createdAtMs: Date.now(),
      outcome: "blocked",
      turnId: "stored-blocked",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("idle");

    // Input that replaces a Turn cancels it, and its queued work stays.
    await recordTurnStart(getAppContext(), conversationId, "stored-cancelled");
    await createTurnLifecycle(getAppContext()).complete({
      conversationId,
      createdAtMs: Date.now(),
      outcome: "cancelled",
      turnId: "stored-cancelled",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("working");

    await recordAuthorizationRequested(getAppContext(), {
      actorId: SLACK_VIEWER.slackUserId,
      authorizationId: "stored-sign-in",
      conversationId,
      delivery: "private_link_sent",
      kind: "mcp",
      provider: "notion",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("needs_input");
    await recordAuthorizationCompleted(getAppContext(), {
      actorId: SLACK_VIEWER.slackUserId,
      authorizationId: "stored-sign-in",
      conversationId,
      kind: "mcp",
      provider: "notion",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("working");
  });

  it("needs input while a question waits, until a person dismisses it", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000170",
    );
    await recordTurnStart(getAppContext(), conversationId, "stored-asked");
    const question = await addItem(
      getAppContext(),
      conversationId,
      ACTION_ITEM,
    );
    await createTurnLifecycle(getAppContext()).complete({
      awaitingAnswer: true,
      conversationId,
      createdAtMs: Date.now(),
      outcome: "no_reply",
      turnId: "stored-asked",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("needs_input");
    // A Slack thread message that does not mention Junior is only stored.
    await getAppContext().stores.events.append(conversationId, [
      {
        createdAtMs: Date.now(),
        data: {
          type: "message",
          messageId: "stored-passive",
          role: "user",
          text: "unrelated chatter",
          meta: { explicitMention: false },
        },
      },
    ]);
    await expect(fixture.status(conversationId)).resolves.toBe("needs_input");
    // The record of a dismiss is a person's message, so the wait ends.
    const dismissed = await fixture.request(
      `/api/inbox-items/${question}/actions`,
      {
        body: JSON.stringify({ action: "dismiss" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(dismissed.status).toBe(200);
    await expect(fixture.status(conversationId)).resolves.toBe("done");
  });

  it("is idle, not done, after a result while a Watch is live", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000180",
    );
    await recordTurnStart(getAppContext(), conversationId, "stored-watch");
    await createTurnLifecycle(getAppContext()).complete({
      conversationId,
      createdAtMs: Date.now(),
      liveWatch: true,
      outcome: "success",
      turnId: "stored-watch",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("idle");
  });

  it("keeps working when an older Turn ends after a newer one starts", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000190",
    );
    await recordTurnStart(getAppContext(), conversationId, "stored-older");
    await recordTurnStart(getAppContext(), conversationId, "stored-newer");
    await recordTurnCompletion(getAppContext(), conversationId, "stored-older");
    await expect(fixture.status(conversationId)).resolves.toBe("working");
  });
});
