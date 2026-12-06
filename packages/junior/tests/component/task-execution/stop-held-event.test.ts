import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRun } from "@/chat/agent/types";
import { stopConversation } from "@/chat/conversations/stop";
import { enqueueAutomatedInput } from "@/chat/conversations/session-stop";
import {
  createConversationId,
  recordWebConversationActivity,
} from "@/chat/conversations/web-input";
import { createEventInboundMessage } from "@/chat/events/notification";
import { completedAgentRun } from "@/chat/runtime/agent-run-outcome";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { processConversationWork } from "@/chat/task-execution/worker";
import {
  createConversationFixture,
  stoppedConversationMessageTexts,
} from "../../fixtures/conversation";
import { createConversationWorkHarness } from "../../fixtures/conversation-work";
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
  // Turn (`stopCoreTurns` in chat/conversations/session-stop.ts).
  it("runs its Turn on the Event and saves no held message", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { actor } = await createConversationFixture(testApp());
    const conversationStore = testApp().stores.conversations;
    const agentRuns: AgentRun[] = [];
    const { process, queue, run, state } = await createConversationWorkHarness(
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
    const conversationId = createConversationId({
      actorEmail: actor.email,
      idempotencyKey: "stop-held-event",
    });
    await recordWebConversationActivity(testApp(), {
      actor,
      conversationId,
      conversationStore,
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
        subscription: { conversationId, id: "watch-1" },
        text: "The deploy check failed.",
      }),
      queue,
      state,
    });
    clock.mockReturnValue(clock() + 120_000);

    let stops = 0;
    // Injected fault: a person's stop lands after the worker claimed the
    // Event and before its run reads it.
    await processConversationWork(testApp(), queue.takeMessage(), {
      conversationStore,
      queue,
      state,
      run: async (context) => {
        if (stops++ === 0) {
          await stopConversation(testApp(), { conversationId, queue });
        }
        return await run(context);
      },
    });
    for (let wakes = 0; wakes < 6 && queue.hasQueuedMessages(); wakes++) {
      await process(queue.takeMessage());
    }

    expect(agentRuns).toHaveLength(1);
    await expect(
      stoppedConversationMessageTexts(testApp(), conversationId),
    ).resolves.toEqual([]);
    expect(
      (
        await getConversationWorkState({
          state: testApp().state,
          conversationId,
        })
      )?.execution.pendingMessages,
    ).toEqual([]);
  });
});
