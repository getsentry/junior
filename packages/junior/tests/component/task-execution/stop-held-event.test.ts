import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRun } from "@/chat/agent/types";
import { stopThread } from "@/threads/stop";
import { enqueueAutomatedInput } from "@/threads/session-stop";
import { createThreadId, recordWebThreadActivity } from "@/threads/web-input";
import { createEventInboundMessage } from "@/chat/events/notification";
import { completedAgentRun } from "@/chat/runtime/agent-run-outcome";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { processThreadWork } from "@/chat/task-execution/worker";
import {
  createThreadFixture,
  stoppedThreadMessageTexts,
} from "../../fixtures/thread";
import { createThreadWorkHarness } from "../../fixtures/thread-work";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a stop of an attempt that took an Event", () => {
  // Intended difference: main's attempt still runs its Turn on the claimed
  // Event and saves no held message. Core drops the Event with the cancelled
  // Turn (`stopThreadTree` in threads/session-stop.ts).
  it("runs its Turn on the Event and saves no held message", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { actor } = await createThreadFixture(testApp());
    const threadStore = testApp().stores.conversations;
    const agentRuns: AgentRun[] = [];
    const { process, queue, run, state } = await createThreadWorkHarness(
      testApp(),
      {
        run: async (agentRun) => {
          agentRuns.push(agentRun);
          return completedAgentRun({
            text: "Looking at it.",
            diagnostics: {
              assistantMessageCount: 1,
              modelId: "fake-agent-model",
              outcome: "success",
              toolCalls: [],
              toolErrorCount: 0,
              toolResultCount: 0,
              usedPrimaryText: true,
            },
          });
        },
      },
    );
    const threadId = createThreadId({
      actorEmail: actor.email,
      idempotencyKey: "stop-held-event",
    });
    await recordWebThreadActivity(testApp(), {
      actor,
      conversationId: threadId,
      conversationStore: threadStore,
      nowMs: clock(),
    });
    await enqueueAutomatedInput(testApp(), {
      message: createEventInboundMessage({
        event: {
          eventKey: "checks-failed",
          eventType: "pull_request.checks.failed",
          identifier: "getsentry/junior#1563",
          namespace: "github",
          occurredAtMs: clock(),
          trustedSummary: "The deploy check failed.",
        },
        subscription: { conversationId: threadId, id: "watch-1" },
        text: "The deploy check failed.",
      }),
      queue,
      state,
    });
    clock.mockReturnValue(clock() + 120_000);

    let stops = 0;
    // Injected fault: a person's stop lands after the worker claimed the
    // Event and before its run reads it.
    await processThreadWork(testApp(), queue.takeMessage(), {
      conversationStore: threadStore,
      queue,
      state,
      run: async (context) => {
        if (stops++ === 0) {
          await stopThread(testApp(), { conversationId: threadId, queue });
        }
        return await run(context);
      },
    });
    for (let wakes = 0; wakes < 6 && queue.hasQueuedMessages(); wakes++) {
      await process(queue.takeMessage());
    }

    expect(agentRuns).toHaveLength(1);
    await expect(
      stoppedThreadMessageTexts(testApp(), threadId),
    ).resolves.toEqual([]);
    expect(
      (
        await getThreadWorkState({
          state: testApp().state,
          conversationId: threadId,
        })
      )?.execution.pendingMessages,
    ).toEqual([]);
  });
});
