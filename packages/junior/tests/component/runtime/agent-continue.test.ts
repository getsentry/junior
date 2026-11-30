import { createWebSource } from "@sentry/junior-plugin-api";
import { getAppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPausedTurns,
  wakePausedTurn,
} from "@/chat/task-execution/turn-wake";
import {
  getConversationWorkState,
  startConversationWork,
  releaseConversationWork,
} from "@/chat/task-execution/store";
import { processConversationWork } from "@/chat/task-execution/worker";
import { disconnectStateAdapter, getStateAdapter } from "@/chat/state/adapter";
import {
  getTurnRecord,
  upsertTurnRecord,
} from "@/chat/task-execution/turn-cursor";
import { persistThreadStateById } from "@/chat/runtime/thread-state";
import { createSlackSource } from "@sentry/junior-plugin-api";
import {
  SLACK_DESTINATION,
  createConversationWorkQueueTestAdapter,
} from "../../fixtures/conversation-work";
import { neverRunAgentRunner } from "../../fixtures/agent-runner";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

useAppContext();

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
    await disconnectStateAdapter();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await disconnectStateAdapter();
    restoreEnv("JUNIOR_STATE_ADAPTER", ORIGINAL_ENV.JUNIOR_STATE_ADAPTER);
    vi.restoreAllMocks();
  });

  it("marks paused turns runnable and wakes the durable queue", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const conversationId = "slack:C123:1712345.0001";

    await wakePausedTurn(
      getAppContext(),
      {
        conversationId,
        destination: SLACK_DESTINATION,
        turnId: "turn_msg_1",
        expectedVersion: 3,
      },
      { queue, nowMs: 1_000 },
    );

    expect(queue.sentRecords()).toEqual([
      {
        conversationId,
        idempotencyKey: `agent-continue:${conversationId}:turn_msg_1:3:1000`,
      },
    ]);
    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId,
      }),
    ).resolves.toMatchObject({
      conversationId,
      destination: SLACK_DESTINATION,
      needsRun: true,
      lastEnqueuedAtMs: 1_000,
    });
  });

  it("coalesces continuation wakes while an accepted nudge is recent", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const conversationId = "slack:C123:1712345.0001";

    await wakePausedTurn(
      getAppContext(),
      {
        conversationId,
        destination: SLACK_DESTINATION,
        turnId: "turn_msg_1",
        expectedVersion: 3,
      },
      { queue, nowMs: 1_000 },
    );
    queue.clearSentRecords();

    await wakePausedTurn(
      getAppContext(),
      {
        conversationId,
        destination: SLACK_DESTINATION,
        turnId: "turn_msg_1",
        expectedVersion: 4,
      },
      { queue, nowMs: 2_000 },
    );

    expect(queue.sentRecords()).toEqual([]);
    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId,
      }),
    ).resolves.toMatchObject({
      conversationId,
      needsRun: true,
      lastEnqueuedAtMs: 1_000,
    });
  });

  it("fails a running turn only after exclusive ownership is available", async () => {
    const { runNextPausedTurn } =
      await import("@/chat/task-execution/paused-turn");
    const conversationId = "slack:C123:1712345.0006";
    const turnId = "turn_msg_6";
    const state = getStateAdapter();
    await state.connect();

    await upsertTurnRecord(getAppContext(), {
      conversationId,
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
    await persistThreadStateById(getAppContext(), conversationId, {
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

    const queue = createConversationWorkQueueTestAdapter();
    await wakePausedTurn(
      getAppContext(),
      {
        conversationId,
        destination: SLACK_DESTINATION,
        turnId,
        expectedVersion: 1,
      },
      { queue, state },
    );
    const owner = await startConversationWork(getAppContext(), {
      conversationId,
      state,
    });
    if (owner.status !== "acquired") throw new Error("Expected worker lease");
    const worker = {
      queue,
      state,
      run: async () => {
        await runNextPausedTurn(conversationId, {
          app: getAppContext(),
          agentRunner: agentRunnerShouldNotRun,
          pausedTurns: createPausedTurns(getAppContext()),
          sendPluginTask: createVercelPluginTaskSender(getAppContext()),
        });
        return { status: "completed" as const };
      },
    };
    await expect(
      processConversationWork(getAppContext(), queue.takeMessage(), worker),
    ).resolves.toEqual({ status: "active" });
    await expect(
      getTurnRecord(getAppContext(), conversationId, turnId),
    ).resolves.toMatchObject({
      state: "running",
    });

    await releaseConversationWork(getAppContext(), {
      conversationId,
      leaseToken: owner.leaseToken,
      state,
    });
    await processConversationWork(getAppContext(), queue.takeMessage(), worker);
    await expect(
      getTurnRecord(getAppContext(), conversationId, turnId),
    ).resolves.toMatchObject({
      state: "failed",
      errorMessage: "Turn lost its worker before reaching a safe boundary",
    });
  });

  it("fails continuation summaries whose metadata cannot materialize", async () => {
    const { runNextPausedTurn } =
      await import("@/chat/task-execution/paused-turn");
    const conversationId = "slack:C123:1712345.0003";

    await upsertTurnRecord(getAppContext(), {
      source: createWebSource(conversationId),
      conversationId,
      turnId: "turn_msg_3",
      sliceId: 1,
      state: "paused",
      destination: SLACK_DESTINATION,
      resumeReason: "timeout",
      piMessages: [],
    });

    await expect(
      runNextPausedTurn(conversationId, {
        app: getAppContext(),
        agentRunner: agentRunnerShouldNotRun,
        pausedTurns: createPausedTurns(getAppContext()),
        sendPluginTask: createVercelPluginTaskSender(getAppContext()),
      }),
    ).resolves.toBe(false);
    await expect(
      getTurnRecord(getAppContext(), conversationId, "turn_msg_3"),
    ).resolves.toMatchObject({
      state: "failed",
      errorMessage: "Awaiting paused-turn metadata could not be materialized",
    });
  });

  it("fails stale continuations skipped during resume startup", async () => {
    const { runNextPausedTurn } =
      await import("@/chat/task-execution/paused-turn");
    const conversationId = "slack:C123:1712345.0004";
    const sessionId = "turn_1712345_0004";

    await upsertTurnRecord(getAppContext(), {
      conversationId,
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
    await persistThreadStateById(getAppContext(), conversationId, {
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
      runNextPausedTurn(conversationId, {
        app: getAppContext(),
        agentRunner: agentRunnerShouldNotRun,
        pausedTurns: createPausedTurns(getAppContext()),
        sendPluginTask: createVercelPluginTaskSender(getAppContext()),
      }),
    ).resolves.toBe(false);
    await expect(
      getTurnRecord(getAppContext(), conversationId, sessionId),
    ).resolves.toMatchObject({
      state: "failed",
      errorMessage: "Awaiting paused turn was stale before it could run",
    });
  });
});
