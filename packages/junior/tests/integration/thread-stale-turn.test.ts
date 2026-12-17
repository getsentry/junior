import { describe, expect, it } from "vitest";
import { createWebSource } from "@sentry/junior-plugin-api";
import {
  appendAndEnqueueWebMessage,
  buildWebInboundMessage,
  threadTurnIdForMessage,
  createAndEnqueueThread,
} from "@/threads/web-input";
import { createThreadTurnWorker } from "@/chat/task-execution/thread-turn";
import { resolveMailboxTurnWork } from "@/chat/task-execution/mailbox-turn";
import type { AgentRun } from "@/chat/agent/types";
import { createEventInboundMessage } from "@/chat/events/notification";
import { createWatch, listWatches } from "@/chat/events/store";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";
import type { ThreadWorkerContext } from "@/chat/task-execution/worker";
import {
  getTurnRecord,
  saveTurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import {
  createThreadFixture,
  emptyThreadTurnAttempt,
} from "../fixtures/thread";
import { createModelAgentRunnerForRun } from "../fixtures/agent-runner";
import { createModelStream } from "../fixtures/model-stream";
import { useAppContext } from "../fixtures/app-context";
import { useMainTurnEngine } from "../fixtures/main-turn-engine";

useMainTurnEngine();

const testApp = useAppContext();

describe("Conversation mailbox Turn after a stopped Turn", () => {
  it("supersedes the open Turn cursor when new input starts a Turn", async () => {
    const { actor, threadStore, queue, state } =
      await createThreadFixture(testApp());
    const first = await createAndEnqueueThread(
      testApp(),
      { actor, idempotencyKey: "stale-turn-1", message: "First request." },
      { threadStore, queue, state },
    );
    const { threadId } = first;
    const destination = { platform: "local" as const, threadId };
    const staleTurnId = threadTurnIdForMessage(first.messageId);
    await saveTurnCheckpoint(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      mode: "paused",
      threadId,
      turnId: staleTurnId,
      sliceId: 1,
      reason: "yield",
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "First request." }],
          timestamp: Date.now(),
        },
      ],
      destination,
      source: createWebSource(threadId),
      actor,
      surface: "api",
    });

    const second = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor,
        threadId,
        idempotencyKey: "stale-turn-2",
        message: "Second request.",
      },
      { threadStore, queue, state },
    );
    const worker = createThreadTurnWorker(testApp(), {
      run: async () => {
        throw new Error("Run stops after the Turn starts");
      },
    });
    const context = {
      attempt: {
        ...emptyThreadTurnAttempt({ threadId, destination }),
        messages: [
          buildWebInboundMessage({
            actor,
            threadId,
            destination,
            message: "Second request.",
            messageId: second.messageId,
          }),
        ],
      },
      threadId,
      destination,
      shouldYield: () => false,
      checkIn: async () => true,
    };
    const resolved = await resolveMailboxTurnWork(testApp(), context);
    if (!resolved) throw new Error("Expected Conversation mailbox work");
    await expect(worker(context, resolved)).rejects.toThrow(
      "Run stops after the Turn starts",
    );

    await expect(
      getTurnRecord(testApp(), threadId, staleTurnId),
    ).resolves.toMatchObject({ state: "abandoned" });
    await expect(
      resolveMailboxTurnWork(testApp(), {
        ...context,
        attempt: emptyThreadTurnAttempt({ threadId, destination }),
      }),
    ).resolves.toBeUndefined();
  });

  it("fails the Turn record when the last attempt fails", async () => {
    const { threadStore, queue, state } = await createThreadFixture(testApp());
    const threadId = "slack:C9M";
    const destination = {
      platform: "slack" as const,
      teamId: "T123",
      channelId: "C9M",
    };
    await threadStore.recordActivity({
      threadId,
      destination,
      nowMs: 1,
      source: "slack",
    });
    const message = createEventInboundMessage({
      event: {
        eventKey: "checks-failed-last-attempt",
        eventType: "pull_request.checks.failed",
        identifier: "getsentry/junior#1563",
        namespace: "github",
        occurredAtMs: 2,
        trustedSummary: "Code change checks failed",
      },
      receivedAtMs: 2,
      subscription: {
        threadId,
        id: "resource-subscription-last-attempt",
      },
      text: "Code change checks failed",
    });
    await appendAndEnqueueInboundMessage(testApp(), {
      threadStore,
      message,
      queue,
      state,
    });
    const turnId = threadTurnIdForMessage(message.inboundMessageId);
    const agentRuns: AgentRun[] = [];
    const worker = createThreadTurnWorker(
      testApp(),
      createModelAgentRunnerForRun(testApp(), (run) => {
        agentRuns.push(run);
        return createModelStream([
          { type: "toolCall", name: "systemTime", arguments: {} },
          { type: "text", text: "Checks failed on lint." },
        ]);
      }),
      async () => {
        throw new Error("Slack is unavailable");
      },
    );
    const wake = (messages: ThreadWorkerContext["attempt"]["messages"]) => ({
      attempt: {
        ...emptyThreadTurnAttempt({ threadId, destination }),
        isFinalAttempt: true,
        messages,
      },
      checkIn: async () => true,
      threadId,
      destination,
      shouldYield: () => false,
    });

    const resolved = await resolveMailboxTurnWork(testApp(), wake([message]));
    if (!resolved) throw new Error("Expected Conversation mailbox work");
    await expect(worker(wake([message]), resolved)).resolves.toEqual({
      status: "completed",
    });

    expect(agentRuns).toHaveLength(1);
    await expect(
      getTurnRecord(testApp(), threadId, turnId),
    ).resolves.toMatchObject({
      state: "failed",
    });
    await expect(
      resolveMailboxTurnWork(testApp(), wake([])),
    ).resolves.toBeUndefined();
  }, 10_000);

  it("fails a Turn on its first attempt when a stored record fails its schema", async () => {
    const { actor, threadStore, queue, state } =
      await createThreadFixture(testApp());
    const startTurn = async (idempotencyKey: string) => {
      const accepted = await createAndEnqueueThread(
        testApp(),
        { actor, idempotencyKey, message: "Start a dashboard turn." },
        { threadStore, queue, state },
      );
      const { threadId } = accepted;
      const destination = { platform: "local" as const, threadId };
      const context = {
        attempt: {
          ...emptyThreadTurnAttempt({ threadId, destination }),
          messages: [
            buildWebInboundMessage({
              actor,
              threadId,
              destination,
              message: "Start a dashboard turn.",
              messageId: accepted.messageId,
            }),
          ],
        },
        checkIn: async () => true,
        threadId,
        destination,
        shouldYield: () => false,
      };
      const resolved = await resolveMailboxTurnWork(testApp(), context);
      if (!resolved) throw new Error("Expected Conversation mailbox work");
      return {
        context,
        threadId,
        resolved,
        turnId: threadTurnIdForMessage(accepted.messageId),
      };
    };

    const turnFailures = async (threadId: string) =>
      (await testApp().stores.events.loadHistory(threadId)).flatMap((event) =>
        event.data.type === "turn_failed" ? [event.data.turnId] : [],
      );

    const invalid = await startTurn("invalid-watch-1");
    const watch = await createWatch(
      testApp(),
      {
        threadId: invalid.threadId,
        events: ["pull_request.checks.failed"],
        expiresAtMs: Date.now() + 60_000,
        identifier: "getsentry/junior#1",
        intent: "Report failed checks.",
        label: "getsentry/junior#1",
        namespace: "github",
        resourceType: "pull_request",
      },
      { state },
    );
    await state.set(
      `junior:resource_event_subscription:v5:record:${watch.id}`,
      {
        ...watch,
        status: "unknown",
      },
    );
    const readsWatches = createThreadTurnWorker(testApp(), {
      run: async (run) => {
        await listWatches(testApp(), {
          threadId: run.threadId,
        });
        throw new Error("Expected the Watch read to fail");
      },
    });
    await expect(
      readsWatches(invalid.context, invalid.resolved),
    ).resolves.toEqual({ status: "completed" });
    await expect(turnFailures(invalid.threadId)).resolves.toEqual([
      invalid.turnId,
    ]);

    const transient = await startTurn("transient-failure-1");
    const failsOnce = createThreadTurnWorker(testApp(), {
      run: async () => {
        throw new Error("Model provider is unavailable");
      },
    });
    await expect(
      failsOnce(transient.context, transient.resolved),
    ).rejects.toThrow("Model provider is unavailable");
    await expect(turnFailures(transient.threadId)).resolves.toEqual([]);
  });
});
