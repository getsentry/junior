import { afterEach, describe, expect, it, vi } from "vitest";
import { createAcpThreads } from "@/api/acp/threads";
import { stopChildAgentsOf } from "@/chat/child-agents/stop";
import { getAgentReplyMessageId } from "@/chat/child-agents/ids";
import { stopThreadTurnResponseSchema } from "@/api/schema";
import type { AgentRun } from "@/chat/agent/types";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
  webActorFromUser,
} from "@/threads/web-input";
import { legacyWebActorUserId } from "@/threads/legacy-web-actor-id";
import { stopThreadTree } from "@/threads/session-stop";
import { getThreadStoppedAtMs, resumeThreadTree } from "@/threads/stop-state";
import { stopThread } from "@/threads/stop";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import {
  ackMessages,
  completeThreadWork,
  getThreadWorkState,
  startThreadWork,
} from "@/chat/task-execution/store";
import {
  createThreadFixture,
  stoppedThreadMessageTexts,
  type ThreadFixture,
} from "../../../fixtures/thread";
import {
  abortableAgentRunner,
  expectChildAgentStopped,
  spawnInput,
  loadTurnEvents,
  spawnChildAgent,
  startRunningChildAgent,
  createPublishChildTurn,
} from "../../../fixtures/child-agents";
import { neverRunAgentRunner } from "../../../fixtures/agent-runner";
import { startChildAgent } from "../../../fixtures/child-agent-start";
import {
  createThreadWorkHarness,
  deferred,
} from "../../../fixtures/thread-work";
import { finishRun } from "../../../fixtures/thread-input";
import { signedInViewer } from "../../../fixtures/user";
import { stopRequest } from "../../../fixtures/thread-stop";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function parentMailboxEventTypes(
  conversationId: string,
  state: ThreadFixture["state"],
): Promise<string[]> {
  const messages =
    (await getThreadWorkState({ conversationId, state }))?.messages ?? [];
  return messages.flatMap((message) => {
    const metadata = message.input.metadata;
    return isEventMailboxMetadata(metadata) ? [metadata.event.eventType] : [];
  });
}

async function startParentTurn(fixture: ThreadFixture, idempotencyKey: string) {
  const { actor, conversationStore, queue, state } = fixture;
  const created = await createAndEnqueueThread(
    testApp(),
    { actor, idempotencyKey, message: "Start a long Turn." },
    { conversationStore, queue, state },
  );
  const lease = await startThreadWork(testApp(), {
    conversationId: created.threadId,
    conversationStore,
    state,
  });
  if (lease.status !== "acquired") throw new Error("Expected work lease");
  await ackMessages(testApp(), {
    conversationId: created.threadId,
    conversationStore,
    inboundMessageIds: [created.messageId],
    leaseToken: lease.leaseToken,
    state,
  });
  return { created, leaseToken: lease.leaseToken };
}

function lateStopRunner() {
  const started = deferred();
  const toolCallDone = deferred();
  return {
    agentRunner: {
      run: async (run: AgentRun): Promise<never> => {
        started.resolve();
        await toolCallDone.promise;
        const signal = run.signal!;
        if (!signal.aborted) {
          await new Promise((resolve) =>
            signal.addEventListener("abort", resolve, { once: true }),
          );
        }
        throw signal.reason;
      },
    },
    started,
    toolCallDone,
  };
}

describe("conversation stop API", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
  });

  it("stops the active Turn and its child agents and returns only the viewer's queued text", async () => {
    const fixture = await createThreadFixture(testApp());
    const { actor, conversationStore, queue, state } = fixture;
    const { created } = await startParentTurn(fixture, "stop-root");
    const child = await startRunningChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "stop-child",
      parentConversationId: created.threadId,
      queue,
      state,
    });
    const queued = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor,
        conversationId: created.threadId,
        idempotencyKey: "stop-queued",
        message: "Queued while running.",
      },
      { conversationStore, queue, state },
    );
    const legacyQueued = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor: { ...actor, userId: legacyWebActorUserId(actor.email) },
        conversationId: created.threadId,
        idempotencyKey: "stop-queued-legacy",
        message: "Queued before the deploy.",
      },
      { conversationStore, queue, state },
    );
    const otherActor = webActorFromUser(
      await signedInViewer(testApp(), "bob@example.com"),
    );
    const otherQueued = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor: otherActor,
        conversationId: created.threadId,
        idempotencyKey: "stop-queued-other",
        message: "Bob's queued note.",
      },
      { conversationStore, queue, state },
    );

    const stranger = await stopRequest(
      testApp(),
      fixture,
      created.threadId,
      "stranger@example.com",
    );
    expect(stranger.status).toBe(404);

    const response = await stopRequest(
      testApp(),
      fixture,
      created.threadId,
      actor.email,
    );
    expect(response.status).toBe(200);
    expect(stopThreadTurnResponseSchema.parse(await response.json())).toEqual({
      threadId: created.threadId,
      status: "requested",
      stoppedInboundMessageIds: [
        queued.messageId,
        legacyQueued.messageId,
        otherQueued.messageId,
      ],
      stoppedMessages: [
        { inboundMessageId: queued.messageId, text: "Queued while running." },
        {
          inboundMessageId: legacyQueued.messageId,
          text: "Queued before the deploy.",
        },
      ],
    });
    await expectChildAgentStopped(testApp(), child, state);
  });

  it("stops child agents that still run after the parent Turn ended", async () => {
    const work = await createThreadWorkHarness(testApp(), {
      run: (run) => finishRun(testApp(), run),
    });
    const fixture = {
      ...(await createThreadFixture(testApp())),
      queue: work.queue,
    };
    const { actor, conversationStore, queue, state } = fixture;
    const { created, leaseToken } = await startParentTurn(
      fixture,
      "stop-idle-root",
    );
    const done = await spawnChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "stop-idle-done-child",
      parentConversationId: created.threadId,
      queue,
      state,
    });
    await work.process(queue.takeMessageFor(done.childConversationId));
    await createPublishChildTurn(testApp(), { queue, state })({
      actor: spawnInput.actor,
      conversationId: done.childConversationId,
      update: { status: "done", text: "Child fact: 42." },
      turnId: "turn_done-child",
    });
    await ackMessages(testApp(), {
      conversationId: created.threadId,
      conversationStore,
      inboundMessageIds: [
        getAgentReplyMessageId(done.childConversationId, "turn_done-child"),
      ],
      leaseToken,
      state,
    });
    await completeThreadWork(testApp(), {
      conversationId: created.threadId,
      conversationStore,
      leaseToken,
      state,
    });
    const child = await startRunningChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "stop-idle-child",
      parentConversationId: created.threadId,
      queue,
      state,
    });

    const response = await stopRequest(
      testApp(),
      fixture,
      created.threadId,
      actor.email,
    );
    expect(response.status).toBe(200);
    expect(
      stopThreadTurnResponseSchema.parse(await response.json()),
    ).toMatchObject({ status: "no_work" });
    await expectChildAgentStopped(testApp(), child, state);
    await expect(
      getThreadStoppedAtMs(testApp(), created.threadId),
    ).resolves.toBeDefined();
    await expect(
      getThreadStoppedAtMs(testApp(), done.childConversationId),
    ).resolves.toBeDefined();
  });

  it("stops child agents when an ACP client cancels the parent Turn", async () => {
    const fixture = await createThreadFixture(testApp());
    const { actor, conversationStore, queue, state } = fixture;
    const { created } = await startParentTurn(fixture, "acp-stop-root");
    const child = await startRunningChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "acp-stop-child",
      parentConversationId: created.threadId,
      queue,
      state,
    });
    const conversations = createAcpThreads(testApp(), {
      sql: testApp().sql,
      conversationStore,
      eventStore: testApp().stores.events,
      queue,
      state,
    });

    await expect(
      conversations.cancel({
        conversationId: created.threadId,
        user: await signedInViewer(testApp(), actor.email),
      }),
    ).resolves.toBe("cancelled");
    await expectChildAgentStopped(testApp(), child, state);
    await expect(
      getThreadStoppedAtMs(testApp(), created.threadId),
    ).resolves.toBeDefined();
  });

  it("reports a person's stop of a child agent to its parent and stops the agents below it", async () => {
    const runner = abortableAgentRunner();
    const work = await createThreadWorkHarness(testApp(), runner.agentRunner);
    const fixture = {
      ...(await createThreadFixture(testApp())),
      queue: work.queue,
    };
    const { actor, conversationStore, queue, state } = fixture;
    const { created } = await startParentTurn(fixture, "stop-child-root");
    const child = await spawnChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "stop-child-directly",
      parentConversationId: created.threadId,
      queue,
      state,
    });
    const helper = await spawnChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "stop-child-helper",
      parentConversationId: child.childConversationId,
      queue,
      state,
    });
    const processing = work.process(
      queue.takeMessageFor(child.childConversationId),
    );
    await runner.started();

    const response = await stopRequest(
      testApp(),
      fixture,
      child.childConversationId,
      actor.email,
    );
    expect(response.status).toBe(200);
    expect(
      stopThreadTurnResponseSchema.parse(await response.json()),
    ).toMatchObject({ status: "requested" });
    await expect(processing).resolves.toMatchObject({ status: "completed" });

    await expect(
      parentMailboxEventTypes(created.threadId, state),
    ).resolves.toEqual(["agent.update"]);
    const [stopped] =
      (
        await getThreadWorkState({
          conversationId: created.threadId,
          state,
        })
      )?.messages ?? [];
    expect(stopped?.input.text).toMatch(/^<agent-result [^>]*status="stopped"/);
    await expect(
      getThreadStoppedAtMs(testApp(), child.childConversationId),
    ).resolves.toBeDefined();
    const childStoppedAtMs = await getThreadStoppedAtMs(
      testApp(),
      child.childConversationId,
    );
    expect(childStoppedAtMs).toBeDefined();
    await expect(
      getThreadStoppedAtMs(testApp(), helper.childConversationId),
    ).resolves.toBe(childStoppedAtMs);
    await expect(
      getThreadStoppedAtMs(testApp(), created.threadId),
    ).resolves.toBeUndefined();

    const rootStopAtMs = childStoppedAtMs! - 1_000;
    await stopThread(testApp(), {
      conversationId: created.threadId,
      conversationStore,
      message: {
        conversationId: created.threadId,
        createdAtMs: rootStopAtMs,
        inboundMessageId: "late-root-stop",
        source: "web",
      },
      queue,
      state,
    });
    await expect(
      getThreadStoppedAtMs(testApp(), created.threadId),
    ).resolves.toBe(rootStopAtMs);
    await resumeThreadTree(testApp(), created.threadId, rootStopAtMs + 1);
    for (const conversationId of [
      child.childConversationId,
      helper.childConversationId,
    ]) {
      await expect(
        getThreadStoppedAtMs(testApp(), conversationId),
      ).resolves.toBe(childStoppedAtMs);
    }
  });

  it("drops a child result that waits when a person stops the parent", async () => {
    const work = await createThreadWorkHarness(
      testApp(),
      neverRunAgentRunner(),
    );
    const fixture = {
      ...(await createThreadFixture(testApp())),
      queue: work.queue,
    };
    const { actor, conversationStore, queue, state } = fixture;
    const { created, leaseToken } = await startParentTurn(
      fixture,
      "stop-result-root",
    );
    await completeThreadWork(testApp(), {
      conversationId: created.threadId,
      conversationStore,
      leaseToken,
      state,
    });
    const child = await spawnChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "stop-result-child",
      parentConversationId: created.threadId,
      queue,
      state,
    });
    await createPublishChildTurn(testApp(), { queue, state })({
      actor: spawnInput.actor,
      conversationId: child.childConversationId,
      update: { status: "blocked", text: "Child needs a token." },
      turnId: "turn_blocked-child",
    });
    await expect(
      parentMailboxEventTypes(created.threadId, state),
    ).resolves.toEqual(["agent.update"]);

    const response = await stopRequest(
      testApp(),
      fixture,
      created.threadId,
      actor.email,
    );
    expect(response.status).toBe(200);
    await expect(
      parentMailboxEventTypes(created.threadId, state),
    ).resolves.toEqual([]);
    await expect(
      stoppedThreadMessageTexts(testApp(), created.threadId),
    ).resolves.toEqual([]);
    await expect(
      work.process(queue.takeMessageFor(created.threadId)),
    ).resolves.toMatchObject({ status: "no_work" });
    await expect(loadTurnEvents(testApp(), created.threadId)).resolves.toEqual(
      [],
    );
  });

  it("keeps the stop below a child agent when its run sees the stop late", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const fixture = await createThreadFixture(testApp());
    const { actor, conversationStore, queue, state } = fixture;
    const { created } = await startParentTurn(fixture, "late-cascade-root");
    const child = await startRunningChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "late-cascade-child",
      parentConversationId: created.threadId,
      queue,
      state,
    });
    const grandchild = await spawnChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "late-cascade-grandchild",
      parentConversationId: child.child.childConversationId,
      queue,
      state,
    });
    const response = await stopRequest(
      testApp(),
      fixture,
      created.threadId,
      actor.email,
    );
    expect(response.status).toBe(200);
    const stoppedAtMs = clock();
    await expect(
      getThreadStoppedAtMs(testApp(), grandchild.childConversationId),
    ).resolves.toBe(stoppedAtMs);

    clock.mockReturnValue(clock() + 1_000);
    await stopChildAgentsOf(testApp(), child.child.childConversationId, state);
    await expect(
      getThreadStoppedAtMs(testApp(), grandchild.childConversationId),
    ).resolves.toBe(stoppedAtMs);

    clock.mockReturnValue(clock() + 1_000);
    await resumeThreadTree(testApp(), created.threadId, clock());
    clock.mockReturnValue(clock() + 1_000);
    await stopChildAgentsOf(testApp(), child.child.childConversationId, state);
    await expect(
      getThreadStoppedAtMs(testApp(), grandchild.childConversationId),
    ).resolves.toBeUndefined();
  });

  it("stops a child agent that a stopped child agent spawned before its run saw the stop", async () => {
    const lateStop = lateStopRunner();
    const work = await createThreadWorkHarness(testApp(), lateStop.agentRunner);
    const fixture = {
      ...(await createThreadFixture(testApp())),
      queue: work.queue,
    };
    const { conversationStore, queue, state } = fixture;
    const { created } = await startParentTurn(fixture, "missed-spawn-root");
    const { childConversationId } = await spawnChildAgent(testApp(), {
      conversationStore,
      idempotencyKey: "missed-spawn-child",
      parentConversationId: created.threadId,
      queue,
      state,
    });
    const processing = work.process(queue.takeMessageFor(childConversationId));
    await lateStop.started.promise;
    const stoppedAtMs = Date.now();
    const missed = await startChildAgent(testApp(), {
      actor: spawnInput.actor,
      conversationStore,
      idempotencyKey: "missed-spawn-grandchild",
      nowMs: stoppedAtMs + 1_000,
      parentConversationId: childConversationId,
      queue,
      state,
    });
    queue.takeMessageFor(missed);
    await stopThreadTree(testApp(), [childConversationId], {
      queue,
      state,
      stoppedAtMs,
    });
    lateStop.toolCallDone.resolve();
    await expect(processing).resolves.toMatchObject({ status: "completed" });
    await expect(getThreadStoppedAtMs(testApp(), missed)).resolves.toBe(
      stoppedAtMs,
    );
  });

  it("stops a child agent that a stopped root spawned before its run saw the stop", async () => {
    const lateStop = lateStopRunner();
    const work = await createThreadWorkHarness(testApp(), lateStop.agentRunner);
    const fixture = {
      ...(await createThreadFixture(testApp())),
      queue: work.queue,
    };
    const { actor, conversationStore, queue, state } = fixture;
    const created = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "late-root-spawn",
        message: "Start a long Turn.",
      },
      { conversationStore, queue, state },
    );
    const processing = work.process(queue.takeMessageFor(created.threadId));
    await lateStop.started.promise;
    const stoppedAtMs = Date.now();
    const missed = await startChildAgent(testApp(), {
      actor: spawnInput.actor,
      conversationStore,
      idempotencyKey: "late-root-spawn-child",
      nowMs: stoppedAtMs + 1_000,
      parentConversationId: created.threadId,
      queue,
      state,
    });
    queue.takeMessageFor(missed);
    await stopThreadTree(testApp(), [created.threadId], {
      queue,
      state,
      stoppedAtMs,
    });
    lateStop.toolCallDone.resolve();
    await expect(processing).resolves.toMatchObject({ status: "completed" });

    await expect(getThreadStoppedAtMs(testApp(), missed)).resolves.toBe(
      stoppedAtMs,
    );
    await resumeThreadTree(testApp(), created.threadId, stoppedAtMs + 2_000);
    await expect(
      getThreadStoppedAtMs(testApp(), missed),
    ).resolves.toBeUndefined();
  });
});
