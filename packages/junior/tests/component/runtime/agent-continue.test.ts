import { createWebSource } from "@sentry/junior-plugin-api";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPausedTurns,
  wakePausedTurn,
} from "@/chat/task-execution/turn-wake";
import {
  getThreadWorkState,
  startThreadWork,
  releaseThreadWork,
} from "@/chat/task-execution/store";
import { processThreadWork } from "@/chat/task-execution/worker";
import {
  getTurnRecord,
  upsertTurnRecord,
} from "@/chat/task-execution/turn-cursor";
import { persistThreadStateById } from "@/chat/runtime/thread-state";
import { createSlackSource } from "@sentry/junior-plugin-api";
import {
  SLACK_DESTINATION,
  createThreadWorkQueueTestAdapter,
} from "../../fixtures/thread-work";
import { neverRunAgentRunner } from "../../fixtures/agent-runner";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

function slackSessionSource(threadTs: string) {
  return createSlackSource({
    teamId: SLACK_DESTINATION.teamId,
    channelId: SLACK_DESTINATION.channelId,
    threadTs,
    visibility: "private",
  });
}

const ORIGINAL_ENV = vi.hoisted(() => {
  const original = {
    JUNIOR_STATE_ADAPTER: process.env["JUNIOR_STATE_ADAPTER"],
  };
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
  return original;
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

const agentRunnerShouldNotRun = neverRunAgentRunner();

describe("paused turn scheduling", () => {
  beforeEach(async () => {
    process.env["JUNIOR_STATE_ADAPTER"] = "memory";
  });

  afterEach(async () => {
    vi.useRealTimers();
    restoreEnv("JUNIOR_STATE_ADAPTER", ORIGINAL_ENV.JUNIOR_STATE_ADAPTER);
    vi.restoreAllMocks();
  });

  it("marks paused turns runnable and wakes the durable queue", async () => {
    const queue = createThreadWorkQueueTestAdapter();
    const threadId = "slack:C123:1712345.0001";

    await wakePausedTurn(
      testApp(),
      {
        conversationId: threadId,
        destination: SLACK_DESTINATION,
        turnId: "turn_msg_1",
        expectedVersion: 3,
      },
      { queue, nowMs: 1_000 },
    );

    expect(queue.sentRecords()).toEqual([
      {
        conversationId: threadId,
        idempotencyKey: `agent-continue:${threadId}:turn_msg_1:3:1000`,
      },
    ]);
    await expect(
      getThreadWorkState({
        state: testApp().state,
        conversationId: threadId,
      }),
    ).resolves.toMatchObject({
      conversationId: threadId,
      destination: SLACK_DESTINATION,
      needsRun: true,
      lastEnqueuedAtMs: 1_000,
    });
  });

  it("coalesces continuation wakes while an accepted nudge is recent", async () => {
    const queue = createThreadWorkQueueTestAdapter();
    const threadId = "slack:C123:1712345.0001";

    await wakePausedTurn(
      testApp(),
      {
        conversationId: threadId,
        destination: SLACK_DESTINATION,
        turnId: "turn_msg_1",
        expectedVersion: 3,
      },
      { queue, nowMs: 1_000 },
    );
    queue.clearSentRecords();

    await wakePausedTurn(
      testApp(),
      {
        conversationId: threadId,
        destination: SLACK_DESTINATION,
        turnId: "turn_msg_1",
        expectedVersion: 4,
      },
      { queue, nowMs: 2_000 },
    );

    expect(queue.sentRecords()).toEqual([]);
    await expect(
      getThreadWorkState({
        state: testApp().state,
        conversationId: threadId,
      }),
    ).resolves.toMatchObject({
      conversationId: threadId,
      needsRun: true,
      lastEnqueuedAtMs: 1_000,
    });
  });

  it("fails a running turn only after exclusive ownership is available", async () => {
    const { runNextPausedTurn } =
      await import("@/chat/task-execution/paused-turn");
    const threadId = "slack:C123:1712345.0006";
    const turnId = "turn_msg_6";
    const state = testApp().state;
    await state.connect();

    await upsertTurnRecord(testApp(), {
      conversationId: threadId,
      turnId: turnId,
      sliceId: 1,
      state: "running",
      destination: SLACK_DESTINATION,
      // The turn already used its lost-worker resume, so recovery fails it.
      lostWorkerResumeCount: 1,
      source: slackSessionSource("1712345.0006"),
      piMessages: [
        {
          role: "user",
          content: [{ type: "text", text: "original request" }],
          timestamp: 1_000,
        },
      ],
    });
    await persistThreadStateById(testApp(), threadId, {
      conversation: {
        schemaVersion: 1,
        messages: [
          {
            id: "1712345.0006",
            role: "user",
            text: "original request",
            createdAtMs: 1_000,
            author: { userId: "U123" },
          },
        ],
        processing: { activeTurnId: turnId },
        vision: { byFileId: {} },
      },
    });

    const queue = createThreadWorkQueueTestAdapter();
    await wakePausedTurn(
      testApp(),
      {
        conversationId: threadId,
        destination: SLACK_DESTINATION,
        turnId,
        expectedVersion: 1,
      },
      { queue, state },
    );
    const owner = await startThreadWork(testApp(), {
      conversationId: threadId,
      state,
    });
    if (owner.status !== "acquired") throw new Error("Expected worker lease");
    const worker = {
      queue,
      state,
      run: async () => {
        await runNextPausedTurn(threadId, {
          app: testApp(),
          agentRunner: agentRunnerShouldNotRun,
          pausedTurns: createPausedTurns(testApp()),
          sendPluginTask: createVercelPluginTaskSender(testApp()),
        });
        return { status: "completed" as const };
      },
    };
    await expect(
      processThreadWork(testApp(), queue.takeMessage(), worker),
    ).resolves.toEqual({ status: "active" });
    await expect(
      getTurnRecord(testApp(), threadId, turnId),
    ).resolves.toMatchObject({
      state: "running",
    });

    await releaseThreadWork(testApp(), {
      conversationId: threadId,
      leaseToken: owner.leaseToken,
      state,
    });
    await processThreadWork(testApp(), queue.takeMessage(), worker);
    await expect(
      getTurnRecord(testApp(), threadId, turnId),
    ).resolves.toMatchObject({
      state: "failed",
      errorMessage: "Turn lost its worker before reaching a safe boundary",
    });
  });

  it("fails continuation summaries whose metadata cannot materialize", async () => {
    const { runNextPausedTurn } =
      await import("@/chat/task-execution/paused-turn");
    const threadId = "slack:C123:1712345.0003";

    await upsertTurnRecord(testApp(), {
      source: createWebSource(threadId),
      conversationId: threadId,
      turnId: "turn_msg_3",
      sliceId: 1,
      state: "paused",
      destination: SLACK_DESTINATION,
      resumeReason: "timeout",
      piMessages: [],
    });

    await expect(
      runNextPausedTurn(threadId, {
        app: testApp(),
        agentRunner: agentRunnerShouldNotRun,
        pausedTurns: createPausedTurns(testApp()),
        sendPluginTask: createVercelPluginTaskSender(testApp()),
      }),
    ).resolves.toBe(false);
    await expect(
      getTurnRecord(testApp(), threadId, "turn_msg_3"),
    ).resolves.toMatchObject({
      state: "failed",
      errorMessage: "Awaiting paused-turn metadata could not be materialized",
    });
  });

  it("fails stale continuations skipped during resume startup", async () => {
    const { runNextPausedTurn } =
      await import("@/chat/task-execution/paused-turn");
    const threadId = "slack:C123:1712345.0004";
    const sessionId = "turn_1712345_0004";

    await upsertTurnRecord(testApp(), {
      conversationId: threadId,
      turnId: sessionId,
      sliceId: 2,
      state: "paused",
      destination: SLACK_DESTINATION,
      source: slackSessionSource("1712345.0004"),
      resumeReason: "timeout",
      piMessages: [
        {
          role: "user",
          content: [{ type: "text", text: "original request" }],
          timestamp: 1_000,
        },
      ],
    });
    await persistThreadStateById(testApp(), threadId, {
      conversation: {
        schemaVersion: 1,
        messages: [
          {
            id: "1712345.0004",
            role: "user",
            text: "original request",
            createdAtMs: 1_000,
            author: {
              userId: "U123",
            },
          },
        ],
        processing: {
          activeTurnId: "turn-newer",
        },
        vision: {
          byFileId: {},
        },
      },
    });

    await expect(
      runNextPausedTurn(threadId, {
        app: testApp(),
        agentRunner: agentRunnerShouldNotRun,
        pausedTurns: createPausedTurns(testApp()),
        sendPluginTask: createVercelPluginTaskSender(testApp()),
      }),
    ).resolves.toBe(false);
    await expect(
      getTurnRecord(testApp(), threadId, sessionId),
    ).resolves.toMatchObject({
      state: "failed",
      errorMessage: "Awaiting paused turn was stale before it could run",
    });
  });
});
