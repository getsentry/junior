import { afterEach, describe, expect, it, vi } from "vitest";
import { getSpawnedChildThreadId } from "@/chat/child-agents/ids";
import { createEventInboundMessage } from "@/chat/events/notification";
import { completedAgentRun } from "@/chat/runtime/agent-run-outcome";
import { createThreadTurnWorker } from "@/chat/task-execution/thread-turn";
import { resolveMailboxTurnWork } from "@/chat/task-execution/mailbox-turn";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";
import { consumeThreadQueueMessage } from "@/chat/task-execution/vercel-callback";
import { createThreadFixture } from "../../fixtures/thread";
import { deliverAssistantMessagesForTest } from "../../fixtures/agent-runner";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

describe("Event Turn delivery to a Location", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
  });

  it("saves a child's Event reply and posts nothing to its root's Location", async () => {
    const { conversationStore, queue, state } =
      await createThreadFixture(testApp());
    const rootThreadId = "slack:C123";
    const destination = {
      platform: "slack" as const,
      teamId: "T123",
      channelId: "C123",
    };
    await conversationStore.recordActivity({
      conversationId: rootThreadId,
      destination,
      nowMs: 1,
      source: "slack",
    });
    const threadId = getSpawnedChildThreadId(rootThreadId, "researcher");
    await conversationStore.createChild({
      childConversationId: threadId,
      kind: "task",
      nowMs: 1,
      parentConversationId: rootThreadId,
    });
    await expect(
      conversationStore.get({ conversationId: threadId }),
    ).resolves.toEqual(
      expect.objectContaining({
        location: expect.objectContaining({ channelId: "C123" }),
      }),
    );
    await appendAndEnqueueInboundMessage(testApp(), {
      conversationStore,
      // Production sends a child to its own worker before this one. Here the
      // Turn worker gets a child with a Destination, to check that it still
      // never posts.
      message: {
        ...createEventInboundMessage({
          event: {
            eventKey: "child-review-requested-1",
            eventType: "pull_request.review.requested",
            identifier: "getsentry/junior#1563",
            namespace: "github",
            occurredAtMs: 2,
            trustedSummary: "Code change review requested",
          },
          receivedAtMs: 2,
          subscription: {
            conversationId: threadId,
            id: "child-subscription-1",
          },
          text: "Code change review requested",
        }),
        destination,
      },
      queue,
      state,
    });
    const deliverMessage = vi.fn(async () => ({
      providerMessageId: "1712346.0002",
    }));
    const worker = createThreadTurnWorker(
      testApp(),
      {
        run: async (run) => {
          await deliverAssistantMessagesForTest(run, [
            { text: "Child handled it." },
          ]);
          return completedAgentRun({
            text: "Child handled it.",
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
      deliverMessage,
    );

    await consumeThreadQueueMessage(testApp(), queue.takeMessage(), {
      messageId: "msg_child_event",
      queue,
      run: async (context) => {
        const resolved = await resolveMailboxTurnWork(testApp(), context);
        if (!resolved) throw new Error("Expected Conversation mailbox work");
        return await worker(context, resolved);
      },
    });

    expect(deliverMessage).not.toHaveBeenCalled();
    const replies = (
      await testApp().stores.events.loadHistory(threadId)
    ).flatMap((event) =>
      event.data.type === "message" && event.data.role === "assistant"
        ? [event.data.text]
        : [],
    );
    expect(replies).toEqual(["Child handled it."]);
  });
});
