import { describe, expect, it } from "vitest";
import { createWebSource } from "@sentry/junior-plugin-api";
import {
  threadTurnIdForMessage,
  createAndEnqueueThread,
} from "@/threads/web-input";
import { saveTurnCheckpoint } from "@/chat/task-execution/checkpoint";
import { resolveMailboxTurnWork } from "@/chat/task-execution/mailbox-turn";
import {
  ackMessages,
  appendInboundMessage,
  completeThreadWork,
  ensureThreadWake,
  getThreadWorkState,
  startThreadWork,
  stopThreadWork,
} from "@/chat/task-execution/store";
import { getSpaceRoot } from "@/spaces/root";
import { setThreadSpace } from "@/spaces/threads";
import { createSpace } from "@/spaces/store";
import type { StateAdapter } from "chat";
import { neverRunAgentRunner } from "../fixtures/agent-runner";
import {
  createThreadFixture,
  emptyThreadTurnAttempt,
} from "../fixtures/thread";
import {
  createThreadWorkHarness,
  inboundMessage,
  type ThreadWorkQueueTestAdapter,
} from "../fixtures/thread-work";
import { signedInViewer } from "../fixtures/user";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

/**
 * Consume the pending input of `conversationId`, then leave the wake that a
 * run which saw its stop late leaves: no input and no open Turn.
 */
async function leaveEmptyWake(
  threadId: string,
  queue: ThreadWorkQueueTestAdapter,
  state: StateAdapter,
): Promise<void> {
  const work = await getThreadWorkState({ conversationId: threadId, state });
  const lease = await startThreadWork(testApp(), {
    conversationId: threadId,
    state,
  });
  if (lease.status !== "acquired") throw new Error("Expected work lease");
  await ackMessages(testApp(), {
    conversationId: threadId,
    inboundMessageIds: work!.messages.map(
      (message) => message.inboundMessageId,
    ),
    leaseToken: lease.leaseToken,
    state,
  });
  await stopThreadWork(testApp(), { conversationId: threadId, state });
  await expect(
    completeThreadWork(testApp(), {
      conversationId: threadId,
      leaseToken: lease.leaseToken,
      resumeIfStopped: true,
      state,
    }),
  ).resolves.toBe("pending");
  await ensureThreadWake(testApp(), {
    conversationId: threadId,
    idempotencyKey: `${threadId}:empty-wake`,
    queue,
    state,
  });
}

describe("Conversation resume wake routing", () => {
  it("routes an empty resume wake to the active Turn", async () => {
    const { actor, conversationStore, queue, state } =
      await createThreadFixture(testApp());
    const accepted = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "resume-1",
        message: "Resume after yield.",
      },
      { conversationStore, queue, state },
    );
    const turnId = threadTurnIdForMessage(accepted.messageId);
    const destination = {
      platform: "local" as const,
      conversationId: accepted.threadId,
    };
    await saveTurnCheckpoint(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      mode: "paused",
      conversationId: accepted.threadId,
      turnId,
      sliceId: 1,
      reason: "yield",
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Resume after yield." }],
          timestamp: Date.now(),
        },
      ],
      destination,
      source: createWebSource(accepted.threadId),
      actor,
      surface: "api",
    });

    const resolved = await resolveMailboxTurnWork(testApp(), {
      attempt: emptyThreadTurnAttempt({
        conversationId: accepted.threadId,
        destination,
      }),
      conversationId: accepted.threadId,
      destination,
      shouldYield: () => false,
      checkIn: async () => true,
    });
    expect(resolved).toEqual({ kind: "resume", turnId });
  });

  it("does not claim dispatch resume wakes that share surface api", async () => {
    await createThreadFixture(testApp());
    const threadId = "agent-dispatch:dispatch_shared_surface";
    const turnId = "dispatch:dispatch_shared_surface";
    const destination = {
      platform: "slack" as const,
      teamId: "T123",
      channelId: "C123",
    };
    await saveTurnCheckpoint(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      source: createWebSource(threadId),
      mode: "paused",
      conversationId: threadId,
      turnId,
      sliceId: 1,
      reason: "yield",
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Dispatch resume wake." }],
          timestamp: Date.now(),
        },
      ],
      destination,
      dispatchId: "dispatch_shared_surface",
      surface: "api",
    });

    const resolved = await resolveMailboxTurnWork(testApp(), {
      attempt: emptyThreadTurnAttempt({
        conversationId: threadId,
        destination,
      }),
      conversationId: threadId,
      destination,
      shouldYield: () => false,
      checkIn: async () => true,
    });
    expect(resolved).toBeUndefined();
  });

  it("completes an empty wake on a root that has no Destination", async () => {
    await createThreadFixture(testApp());
    const { process, queue, state } = await createThreadWorkHarness(
      testApp(),
      neverRunAgentRunner(),
    );
    const threadId = "agent-dispatch:no_destination";
    // Work with no Conversation record, so no Destination.
    const input = inboundMessage("no-destination-input", {
      conversationId: threadId,
      destination: undefined,
    });
    await appendInboundMessage(testApp(), { message: input, state });
    await leaveEmptyWake(threadId, queue, state);

    // The wake has no input, no open Turn, and no Destination to run.
    await expect(
      process(queue.takeMessageFor(threadId)),
    ).resolves.toMatchObject({ status: "completed" });
    await expect(
      getThreadWorkState({ conversationId: threadId, state }),
    ).resolves.toMatchObject({ execution: { status: "idle" } });
  });

  it("completes an empty wake on a web root and on a child that kept its root's Destination", async () => {
    const { actor } = await createThreadFixture(testApp());
    const { process, queue, state } = await createThreadWorkHarness(
      testApp(),
      neverRunAgentRunner(),
    );
    const space = await createSpace(testApp(), {
      creator: await signedInViewer(testApp(), actor.email),
      instructions: null,
      name: "Deploys",
      visibility: "public",
    });
    const lead = await getSpaceRoot(testApp(), space.id);
    // The work of a web root stores its local Destination.
    const [root, child] = await Promise.all(
      ["empty-wake-root", "empty-wake-child"].map(
        async (idempotencyKey) =>
          (
            await createAndEnqueueThread(
              testApp(),
              {
                actor,
                idempotencyKey,
                message: "Check the deploy.",
                visibility: "public",
              },
              { queue, state },
            )
          ).threadId,
      ),
    );
    // In a Space it is a child of the Lead, and its work keeps that
    // Destination.
    await setThreadSpace(
      testApp(),
      child!,
      { rootConversationId: lead.conversationId, spaceId: space.id },
      null,
    );

    for (const threadId of [root!, child!]) {
      await expect(
        getThreadWorkState({ conversationId: threadId, state }),
      ).resolves.toMatchObject({ destination: { platform: "local" } });
      await leaveEmptyWake(threadId, queue, state);
      await expect(
        process(queue.takeMessageFor(threadId)),
      ).resolves.toMatchObject({ status: "completed" });
      await expect(
        getThreadWorkState({ conversationId: threadId, state }),
      ).resolves.toMatchObject({ execution: { status: "idle" } });
    }
  });
});
