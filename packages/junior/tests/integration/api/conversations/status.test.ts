import { randomUUID } from "node:crypto";
import { createWebSource } from "@sentry/junior-plugin-api";
import { inArray } from "drizzle-orm";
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
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import {
  juniorConversations,
  juniorIdentities,
  juniorTurnInbox,
} from "@/db/schema";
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
import { runTestHeartbeat } from "../../../fixtures/conversation-work";
import {
  recordTurnCompletion,
  recordTurnFailure,
  recordTurnStart,
} from "../../../fixtures/turn-start";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

describe("conversation status", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("is working while input waits, then failed when its Turn fails", async () => {
    const fixture = await createStatusFixture(testApp(), failingAgentRunner);
    const conversationId = await fixture.start("stored-failed");
    await expect(fixture.status(conversationId)).resolves.toBe("working");
    await fixture.drain();
    await expect(fixture.status(conversationId)).resolves.toBe("failed");
  });

  it("is failed when its work stops after its worker is lost each time", async () => {
    const fixture = await createStatusFixture(testApp());
    const conversationId = await fixture.start("stored-lost-worker");
    for (let retry = 1; retry <= CONVERSATION_WORK_MAX_RETRIES; retry += 1) {
      const acquiredAtMs = Date.now() + retry * 100_000;
      await startConversationWork(testApp(), {
        conversationId,
        nowMs: acquiredAtMs,
        state: fixture.state,
      });
      await recoverConversationWork(
        {
          config: testApp().config,
          plugins: testApp().plugins,
          state: fixture.state,
          stores: testApp().stores,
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
    const fixture = await createStatusFixture(testApp());
    const conversationId = await fixture.start("stored-lost-record");
    // The record expired. Its active index entry outlives it.
    await fixture.state.delete(`junior:conversation:v2:${conversationId}`);
    const recover = async () =>
      await recoverConversationWork(
        { ...testApp(), state: fixture.state },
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
    const fixture = await createStatusFixture(testApp());
    const conversationId = await fixture.start("stored-check-in");
    const work = await startConversationWork(testApp(), {
      conversationId,
      state: fixture.state,
    });
    if (work.status !== "acquired") throw new Error("Expected the lease");
    await recordTurnStart(testApp(), conversationId, "stored-check-in");
    await recordTurnSummary(testApp(), {
      conversationId,
      sliceId: 1,
      state: "completed",
      turnId: "stored-check-in",
    });
    await recordTurnCompletion(testApp(), conversationId, "stored-check-in");
    await checkInConversationWork({
      conversationId,
      leaseToken: work.leaseToken,
      state: fixture.state,
    });
    await expect(fixture.status(conversationId)).resolves.toBe("done");
  });

  it("is failed when a paused Turn cannot resume", async () => {
    const fixture = await createStatusFixture(testApp());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000200",
    );
    await recordTurnStart(testApp(), conversationId, "stored-paused");
    // A timeout pause of the first slice has no resume metadata.
    await upsertTurnRecord(testApp(), {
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
      app: testApp(),
      pausedTurns: createPausedTurns(testApp(), { queue: fixture.queue }),
      sendPluginTask: createVercelPluginTaskSender(testApp()),
    });
    await expect(fixture.status(conversationId)).resolves.toBe("failed");
  });

  it("is stopped after a stop, until new work ends it", async () => {
    const fixture = await createStatusFixture(testApp());
    const conversationId = await fixture.start("stored-stopped");
    const stopped = await fixture.request(
      `${detailPath(conversationId)}/stop`,
      { method: "POST" },
    );
    expect(stopped.status).toBe(200);
    await expect(fixture.status(conversationId)).resolves.toBe("stopped");
    // New work ends the stop. The next Turn, not the resume, sets working.
    await resumeConversationTree(testApp(), conversationId, Date.now() + 1000);
    await expect(fixture.status(conversationId)).resolves.toBe("idle");
  });

  it("is done after a result, idle after a blocked one, unchanged after a cancelled one, and needs input on a sign-in", async () => {
    const fixture = await createStatusFixture(testApp());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000160",
    );
    await expect(fixture.status(conversationId)).resolves.toBe("idle");
    await recordTurnStart(testApp(), conversationId, "stored-result");
    await recordTurnCompletion(testApp(), conversationId, "stored-result");
    await expect(fixture.status(conversationId)).resolves.toBe("done");

    await recordTurnStart(testApp(), conversationId, "stored-blocked");
    await createTurnLifecycle(testApp()).complete({
      conversationId,
      createdAtMs: Date.now(),
      outcome: "blocked",
      turnId: "stored-blocked",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("idle");

    // Input that replaces a Turn cancels it, and its queued work stays.
    await recordTurnStart(testApp(), conversationId, "stored-cancelled");
    await createTurnLifecycle(testApp()).complete({
      conversationId,
      createdAtMs: Date.now(),
      outcome: "cancelled",
      turnId: "stored-cancelled",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("working");

    await recordAuthorizationRequested(testApp(), {
      actorId: SLACK_VIEWER.slackUserId,
      authorizationId: "stored-sign-in",
      conversationId,
      delivery: "private_link_sent",
      kind: "mcp",
      provider: "notion",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("needs_input");
    await recordAuthorizationCompleted(testApp(), {
      actorId: SLACK_VIEWER.slackUserId,
      authorizationId: "stored-sign-in",
      conversationId,
      kind: "mcp",
      provider: "notion",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("working");
  });

  it("needs input while a question waits, until a person dismisses it", async () => {
    const fixture = await createStatusFixture(testApp());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000170",
    );
    await recordTurnStart(testApp(), conversationId, "stored-asked");
    const question = await addItem(testApp(), conversationId, ACTION_ITEM);
    await createTurnLifecycle(testApp()).complete({
      awaitingAnswer: true,
      conversationId,
      createdAtMs: Date.now(),
      outcome: "no_reply",
      turnId: "stored-asked",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("needs_input");
    // A Slack thread message that does not mention Junior is only stored.
    await testApp().stores.events.append(conversationId, [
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
    const fixture = await createStatusFixture(testApp());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000180",
    );
    await recordTurnStart(testApp(), conversationId, "stored-watch");
    await createTurnLifecycle(testApp()).complete({
      conversationId,
      createdAtMs: Date.now(),
      liveWatch: true,
      outcome: "success",
      turnId: "stored-watch",
    });
    await expect(fixture.status(conversationId)).resolves.toBe("idle");
  });

  it("keeps working when an older Turn ends after a newer one starts", async () => {
    const fixture = await createStatusFixture(testApp());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000190",
    );
    await recordTurnStart(testApp(), conversationId, "stored-older");
    await recordTurnStart(testApp(), conversationId, "stored-newer");
    await recordTurnCompletion(testApp(), conversationId, "stored-older");
    await expect(fixture.status(conversationId)).resolves.toBe("working");
  });

  it("is settled by the heartbeat when it reads working after its Turns ended", async () => {
    const fixture = await createStatusFixture(testApp());
    const root = async (ts: string) =>
      await recordSlackRoot(fixture.conversationStore, ts);
    const completed = await root("1700000000.000200");
    const failed = await root("1700000000.000210");
    const running = await root("1700000000.000220");
    const waiting = await root("1700000000.000230");
    await recordTurnStart(testApp(), completed, "stale-completed");
    await recordTurnCompletion(testApp(), completed, "stale-completed");
    await recordTurnStart(testApp(), failed, "stale-failed");
    await recordTurnFailure(testApp(), failed, "stale-failed");
    await recordTurnStart(testApp(), running, "stale-running");
    await recordTurnStart(testApp(), waiting, "stale-waiting");
    await recordTurnCompletion(testApp(), waiting, "stale-waiting");
    // Core input that placement still holds, as while main runs.
    await testApp().sql.db().insert(juniorIdentities).values({
      id: "identity:status-waiting",
      kind: "user",
      provider: "slack",
      providerSubjectId: "U-status-waiting",
      providerTenantId: "T123",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await testApp()
      .sql.db()
      .insert(juniorTurnInbox)
      .values({
        id: randomUUID(),
        conversationId: waiting,
        actorIdentityId: "identity:status-waiting",
        groupKey: "group:status-waiting",
        source: {
          kind: "slack",
          teamId: "T123",
          channelId: "C123",
          visibility: "public",
        },
        destination: null,
        payload: { text: "a message that waits" },
        idempotencyKey: `slack-event:${waiting}`,
        delivery: "defer",
        sentAt: new Date(),
      });
    // A status write that some path missed, such as a late lease check-in
    // before getsentry/junior#4782.
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ status: "working" })
      .where(
        inArray(juniorConversations.conversationId, [
          completed,
          failed,
          waiting,
        ]),
      );

    await runTestHeartbeat(testApp(), fixture.queue, Date.now());
    await expect(fixture.status(completed)).resolves.toBe("idle");
    await expect(fixture.status(failed)).resolves.toBe("failed");
    await expect(fixture.status(running)).resolves.toBe("working");
    await expect(fixture.status(waiting)).resolves.toBe("working");
  });
});
