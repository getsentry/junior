import { afterEach, expect, it, vi } from "vitest";
import { messageChildAgent } from "@/chat/child-agents/create";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import { stopThread } from "@/threads/stop";
import { enqueueEventNotification } from "@/chat/events/notification";
import {
  createWatch,
  getWatch,
  takeDueTimerWatches,
} from "@/chat/events/store";
import { runTimerWatchHeartbeat } from "@/chat/events/timers";
import { createListWatchesTool } from "@/chat/tools/list-watches";
import { createStopWatchingResourcesTool } from "@/chat/tools/stop-watches";
import { createWatchTimerTool } from "@/chat/tools/watch-timer";
import { readRootThread } from "@/chat/child-agents/root-thread";
import { guardianMessages } from "@/chat/guardian/request";
import { createThreadId, recordWebThreadActivity } from "@/threads/web-input";
import { readTurnWatch } from "@/chat/events/turn-watch";
import { findActorIdentityId } from "@/chat/identities/actor";
import {
  claimThreadAttempt,
  ensureThreadWake,
  getThreadWorkState,
  releaseThreadWork,
  startThreadWork,
} from "@/chat/task-execution/store";
import {
  createThreadFixture,
  createThreadWebHarness,
  stoppedThreadMessageTexts,
} from "../fixtures/thread";
import { runTestHeartbeat } from "../fixtures/thread-work";
import { context, execute } from "../fixtures/event-automations";
import { spawnInput, spawnChildAgent } from "../fixtures/child-agents";
import { useAppContext } from "../fixtures/app-context";
import { useMainTurnEngine } from "../fixtures/main-turn-engine";

useMainTurnEngine();

const testApp = useAppContext();

afterEach(async () => {
  vi.restoreAllMocks();
});

async function timerThread() {
  const fixture = await createThreadWebHarness(testApp());
  const threadId = createThreadId({
    actorEmail: fixture.actor.email,
    idempotencyKey: crypto.randomUUID(),
  });
  await recordWebThreadActivity(testApp(), {
    actor: fixture.actor,
    threadId,
    threadStore: fixture.threadStore,
    nowMs: Date.now(),
  });
  const toolContext = { ...context(testApp()), threadId };
  const tools = {
    listWatches: createListWatchesTool(toolContext),
    stopWatchingResources: createStopWatchingResourcesTool(toolContext),
    watchTimer: createWatchTimerTool(toolContext),
  };
  return { ...fixture, threadId, tools };
}

it("gives a timer Turn's Guardian the creator's lines and the intent", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const { actor, threadStore, queue } = await createThreadFixture(testApp());
  const threadId = createThreadId({
    actorEmail: actor.email,
    idempotencyKey: "timer-creator",
  });
  await recordWebThreadActivity(testApp(), {
    actor,
    threadId,
    threadStore,
    nowMs: clock(),
  });
  const request = "watch the export deploy and tell me when it lands";
  await testApp().stores.events.append(threadId, [
    {
      createdAtMs: clock(),
      data: {
        authorIdentityId: await findActorIdentityId(testApp().sql.db(), actor),
        messageId: "request",
        role: "user",
        text: request,
        type: "message",
      },
    },
  ]);
  const watchTimer = createWatchTimerTool({
    ...context(testApp()),
    threadId,
    watchCreator: { actor },
  });
  const intent = "Check the export deploy.";
  const timer = (await execute(watchTimer, { after_ms: 60_000, intent })) as {
    id: string;
  };
  expect((await getWatch(testApp(), { id: timer.id }))?.creator).toEqual({
    actor,
  });

  clock.mockReturnValue(clock() + 60_000);
  await runTestHeartbeat(testApp(), queue, clock());
  const pending = (await getThreadWorkState({
    threadId,
    state: testApp().state,
  }))!.execution.pendingMessages;
  const watch = readTurnWatch(
    pending.filter((message) => message.source === "event"),
  );
  expect(watch?.creator).toEqual({ actor });

  const messages = guardianMessages({
    context: {
      actor: { platform: "system", name: "event" },
      threadId,
      source: { kind: "event" } as never,
      userIntent: "",
      watch: watch!,
    },
    input: {},
    rootThread: await readRootThread(testApp(), {
      actor: watch!.creator.actor,
      threadId,
    }),
    tool: { description: "Run a command.", name: "bash" },
  });
  expect(messages).toEqual(
    expect.arrayContaining([
      { from: "instruction", text: request },
      { from: "instruction", text: `Watch intent: ${intent}` },
    ]),
  );
});

it("delivers timers once through heartbeat and keeps existing Watch controls", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const { threadId, tools, queue, drain, historyTexts, agentRuns } =
    await timerThread();
  const input = { after_ms: 60_000, intent: "Check the deployment." };
  const timer = (await execute(tools["watchTimer"]!, input, "timer-1")) as {
    id: string;
    fires_at: string;
  };
  const firesAtMs = clock() + 60_000;
  expect(timer).toEqual({
    id: expect.any(String),
    fires_at: new Date(firesAtMs).toISOString(),
  });
  clock.mockReturnValue(clock() + 10_000);
  expect(await execute(tools["watchTimer"]!, input, "timer-1")).toEqual(timer);
  const cancelled = (await execute(
    tools["watchTimer"]!,
    input,
    "timer-cancel",
  )) as { id: string };
  await execute(tools["stopWatchingResources"]!, { id: cancelled.id });
  expect(await execute(tools["listWatches"]!, {})).toMatchObject({
    subscriptions: [{ id: timer.id, fires_at: timer.fires_at }],
  });
  await runTestHeartbeat(testApp(), queue, firesAtMs - 1);
  expect(queue.sentRecords()).toHaveLength(0);

  clock.mockReturnValue(firesAtMs);
  await runTestHeartbeat(testApp(), queue, clock());
  expect(queue.sentRecords()).toEqual([
    expect.objectContaining({ threadId, delayMs: 30_000 }),
  ]);
  const work = await getThreadWorkState({
    state: testApp().state,
    threadId,
  });
  expect(work?.execution.pendingMessages).toHaveLength(1);
  expect(work?.execution.pendingMessages[0]).toMatchObject({
    source: "event",
    delivery: "defer",
    input: {
      text: expect.stringContaining(input.intent),
      metadata: { event: { namespace: "junior", eventType: "timer.fired" } },
    },
  });
  expect(await execute(tools["listWatches"]!, {})).toEqual({
    subscriptions: [],
  });
  await expect(
    execute(tools["stopWatchingResources"]!, { id: timer.id }),
  ).rejects.toThrow("already completed");

  clock.mockReturnValue(clock() + 120_000);
  expect(await execute(tools["watchTimer"]!, input, "timer-1")).toEqual(timer);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  expect(
    (
      await getThreadWorkState({
        state: testApp().state,
        threadId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);
  expect(await takeDueTimerWatches(testApp(), clock())).toEqual([]);
  await drain();
  expect(agentRuns).toHaveLength(1);
  expect(agentRuns[0]!.credentialContext).toEqual({
    actor: { platform: "system", name: "event" },
    subject: expect.objectContaining({
      type: "user",
      userId: "U123",
      allowedWhen: "timer-watch",
      binding: expect.objectContaining({
        threadId,
        watchId: timer.id,
      }),
    }),
  });
  expect(await historyTexts(threadId)).toContain(
    "Conversation request complete.",
  );
});

it("recovers an abandoned claim and a failed queue send without duplicating input", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const { threadId, tools, queue } = await timerThread();
  const timer = (await execute(
    tools["watchTimer"]!,
    { after_ms: 1, intent: "Check once." },
    "timer-retry",
  )) as { id: string };
  clock.mockReturnValue(clock() + 1);
  expect(await takeDueTimerWatches(testApp(), clock())).toMatchObject([
    { id: timer.id },
  ]);
  expect(await takeDueTimerWatches(testApp(), clock())).toEqual([]);
  clock.mockReturnValue(clock() + 120_000);
  queue.rejectSends();
  await expect(
    runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue }),
  ).rejects.toThrow("Timer Watch delivery failed");
  expect(
    (
      await getThreadWorkState({
        state: testApp().state,
        threadId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);
  queue.allowSends();
  clock.mockReturnValue(clock() + 120_000);
  await runTestHeartbeat(testApp(), queue, clock());
  expect(
    (
      await getThreadWorkState({
        state: testApp().state,
        threadId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);
  expect(queue.sentRecords()).toHaveLength(1);
  expect(await execute(tools["listWatches"]!, {})).toEqual({
    subscriptions: [],
  });

  await execute(
    tools["watchTimer"]!,
    { after_ms: 1, intent: "Do not deliver stale work." },
    "timer-expired",
  );
  clock.mockReturnValue(clock() + 24 * 60 * 60 * 1000 + 2);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  expect(await takeDueTimerWatches(testApp(), clock())).toEqual([]);
  expect(
    (
      await getThreadWorkState({
        state: testApp().state,
        threadId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);
});

it("saves timers of a stopped root to its transcript until a person writes", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerThread();
  const { threadId, tools, queue, drain, agentRuns } = fixture;
  const input = { after_ms: 60_000, intent: "Check the deployment." };
  await execute(tools["watchTimer"]!, input, "timer-1");
  await execute(
    tools["watchTimer"]!,
    { after_ms: 600_000, intent: "Check much later." },
    "timer-2",
  );
  await execute(
    tools["watchTimer"]!,
    { after_ms: 3_600_000, intent: "Check after the reply." },
    "timer-3",
  );
  clock.mockReturnValue(clock() + 60_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  expect(
    (
      await getThreadWorkState({
        state: testApp().state,
        threadId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);

  await stopThread(testApp(), { threadId, queue });
  await expect(getThreadStoppedAtMs(testApp(), threadId)).resolves.toBe(
    clock(),
  );
  clock.mockReturnValue(clock() + 600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  await execute(
    tools["watchTimer"]!,
    { after_ms: 60_000, intent: "Check after the stop." },
    "timer-4",
  );
  clock.mockReturnValue(clock() + 60_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(0);
  const saved = (await stoppedThreadMessageTexts(testApp(), threadId)).join(
    "\n",
  );
  expect(saved).toContain("Check the deployment.");
  expect(saved).toContain("Check much later.");
  expect(saved).toContain("Check after the stop.");
  await expect(fixture.status(threadId)).resolves.toBe("stopped");

  await fixture.continue({
    threadId,
    idempotencyKey: "after-stop",
    message: "Keep watching.",
  });
  await drain();
  expect(agentRuns).toHaveLength(1);
  const { context: threadContext, inputs } = agentRuns[0]!.instruction;
  expect(threadContext).toBeUndefined();
  expect(inputs?.map((input) => input.kind)).toEqual([
    "runtime",
    "runtime",
    "runtime",
    "person",
  ]);
  const instruction = JSON.stringify(inputs);
  expect(instruction).toContain("Check much later.");
  expect(instruction).toContain("Keep watching.");
  await expect(fixture.status(threadId)).resolves.toBe("idle");
  await expect(
    getThreadStoppedAtMs(testApp(), threadId),
  ).resolves.toBeUndefined();
  clock.mockReturnValue(clock() + 3_600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(2);
  expect(agentRuns[1]!.source).toMatchObject({ kind: "event" });
});

it("keeps a root stopped when the stop drops queued input", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerThread();
  const { threadId, tools, queue, drain, agentRuns } = fixture;
  await execute(
    tools["watchTimer"]!,
    { after_ms: 600_000, intent: "Check the deployment." },
    "timer-1",
  );
  await execute(
    tools["watchTimer"]!,
    { after_ms: 1_200_000, intent: "Check again later." },
    "timer-2",
  );
  const deployWatch = () =>
    createWatch(testApp(), {
      threadId,
      events: ["deployment.succeeded"],
      expiresAtMs: clock() + 3_600_000,
      identifier: "prj_junior:production",
      intent: "Report deploy results.",
      label: "Vercel deployment junior-prod",
      namespace: "vercel",
      resourceType: "deployment",
    });
  await deployWatch();

  await fixture.continue({
    threadId,
    idempotencyKey: "before-stop",
    message: "Are you there?",
  });
  clock.mockReturnValue(clock() + 1_000);
  await expect(
    stopThread(testApp(), { threadId, queue }),
  ).resolves.toMatchObject({ status: "requested" });
  await drain();
  expect(agentRuns).toHaveLength(0);
  clock.mockReturnValue(clock() + 600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(0);
  expect(await stoppedThreadMessageTexts(testApp(), threadId)).toEqual([
    expect.stringContaining("Check the deployment."),
  ]);

  const recreated = await deployWatch();
  await enqueueEventNotification(testApp(), {
    event: {
      eventKey: "vercel:deploy-1:deployment.succeeded",
      eventType: "deployment.succeeded",
      identifier: recreated.identifier,
      namespace: recreated.namespace,
      occurredAtMs: clock(),
      trustedSummary: "Deploy succeeded.",
    },
    queue,
    subscription: recreated,
  });
  clock.mockReturnValue(clock() + 500_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(0);
  expect(await stoppedThreadMessageTexts(testApp(), threadId)).toEqual([
    expect.stringContaining("Check the deployment."),
    expect.stringContaining("Deploy succeeded."),
    expect.stringContaining("Check again later."),
  ]);
});

it("saves a stopped child's timers until a person writes to its root", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerThread();
  const { agentRuns, threadStore, drain, queue, state } = fixture;
  const { threadId } = await fixture.start({
    idempotencyKey: "root-with-child",
    message: "Start a child.",
  });
  await drain();
  const child = await spawnChildAgent(testApp(), {
    threadStore,
    idempotencyKey: "child-with-timers",
    parentThreadId: threadId,
    queue,
    state,
  });
  const childTools = {
    watchTimer: createWatchTimerTool({
      ...context(testApp()),
      threadId: child.childThreadId,
    }),
  };
  await execute(
    childTools["watchTimer"]!,
    { after_ms: 60_000, intent: "Check soon." },
    "child-timer-1",
  );
  await execute(
    childTools["watchTimer"]!,
    { after_ms: 600_000, intent: "Check later." },
    "child-timer-2",
  );
  await execute(
    childTools["watchTimer"]!,
    { after_ms: 3_600_000, intent: "Check much later." },
    "child-timer-3",
  );

  clock.mockReturnValue(clock() + 1_000);
  await stopThread(testApp(), { threadId, queue });
  await drain();
  await expect(
    getThreadStoppedAtMs(testApp(), child.childThreadId),
  ).resolves.toBe(clock());
  clock.mockReturnValue(clock() + 120_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(1);
  expect(
    await stoppedThreadMessageTexts(testApp(), child.childThreadId),
  ).toEqual([expect.stringContaining("Check soon.")]);

  clock.mockReturnValue(clock() + 1_000);
  await fixture.continue({
    threadId,
    idempotencyKey: "after-root-stop",
    message: "Keep going.",
  });
  await drain();
  await expect(
    getThreadStoppedAtMs(testApp(), child.childThreadId),
  ).resolves.toBeUndefined();
  clock.mockReturnValue(clock() + 600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(
    agentRuns
      .filter((run) => run.threadId === child.childThreadId)
      .map((run) => run.source.kind),
  ).toEqual(["event"]);

  await stopThread(testApp(), {
    threadId: child.childThreadId,
    queue,
  });
  await drain();
  clock.mockReturnValue(clock() + 1_000);
  await fixture.continue({
    threadId,
    idempotencyKey: "after-child-stop",
    message: "Carry on.",
  });
  await drain();
  await expect(
    getThreadStoppedAtMs(testApp(), child.childThreadId),
  ).resolves.toBeDefined();
  clock.mockReturnValue(clock() + 3_600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(
    agentRuns.filter((run) => run.threadId === child.childThreadId),
  ).toHaveLength(1);
  expect(
    await stoppedThreadMessageTexts(testApp(), child.childThreadId),
  ).toEqual([
    expect.stringContaining("Check soon."),
    expect.stringContaining("Check much later."),
  ]);

  await execute(
    childTools["watchTimer"]!,
    { after_ms: 600_000, intent: "Check after the parent's message." },
    "child-timer-4",
  );
  clock.mockReturnValue(clock() + 1_000);
  await messageChildAgent(
    testApp(),
    {
      actor: spawnInput.actor,
      childThreadId: child.childThreadId,
      idempotencyKey: "parent-message",
      input: "Keep watching.",
      parentThreadId: threadId,
      parentToolCallId: "parent-message",
      parentTurnId: "parent-message",
    },
    { threadStore, queue, state },
  );
  await drain();
  await expect(
    getThreadStoppedAtMs(testApp(), child.childThreadId),
  ).resolves.toBeUndefined();
  clock.mockReturnValue(clock() + 600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(
    agentRuns
      .filter((run) => run.threadId === child.childThreadId)
      .slice(1)
      .map((run) => run.source.kind),
  ).toEqual(["parent_message", "event"]);
});

it("holds a timer that arrives while a stop of its root runs", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerThread();
  const { threadId, tools, queue, drain, agentRuns } = fixture;
  await execute(
    tools["watchTimer"]!,
    { after_ms: 60_000, intent: "Check the deployment." },
    "timer-1",
  );
  clock.mockReturnValue(clock() + 60_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);

  await Promise.all([stopThread(testApp(), { threadId, queue }), drain()]);
  await drain();
  expect(agentRuns).toHaveLength(0);
  await expect(stoppedThreadMessageTexts(testApp(), threadId)).resolves.toEqual(
    [expect.stringContaining("Check the deployment.")],
  );
  expect(
    (
      await getThreadWorkState({
        state: testApp().state,
        threadId,
      })
    )?.execution.pendingMessages,
  ).toEqual([]);
});

it("leaves a running attempt's timer to its Turn when a stop holds the rest", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerThread();
  const { agentRuns, threadId, drain, tools, queue, state } = fixture;
  for (const [index, intent] of ["Check once.", "Check again."].entries()) {
    await execute(
      tools["watchTimer"]!,
      { after_ms: 60_000 + index * 1_000, intent },
      `timer-${index}`,
    );
  }
  clock.mockReturnValue(clock() + 120_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  const pending = async () =>
    (
      await getThreadWorkState({
        state: testApp().state,
        threadId,
      })
    )?.execution.pendingMessages ?? [];
  const [running, waiting] = await pending();
  expect(running && waiting).toBeTruthy();

  const lease = await startThreadWork(testApp(), {
    threadId,
    state,
  });
  if (lease.status !== "acquired") throw new Error("Expected a lease");
  await expect(
    claimThreadAttempt({
      threadId,
      inboundMessageIds: [running!.inboundMessageId],
      leaseToken: lease.leaseToken,
      state,
    }),
  ).resolves.toEqual({ status: "claimed" });
  await stopThread(testApp(), { threadId, queue });

  expect(await pending()).toEqual([running]);
  await expect(stoppedThreadMessageTexts(testApp(), threadId)).resolves.toEqual(
    [expect.stringContaining("Check again.")],
  );

  await releaseThreadWork(testApp(), {
    threadId,
    leaseToken: lease.leaseToken,
    state,
  });
  await ensureThreadWake(testApp(), {
    threadId,
    idempotencyKey: "after-attempt",
    queue,
    replaceExistingWake: true,
    state,
  });
  await drain();
  expect(await pending()).toEqual([]);
  expect(agentRuns).toHaveLength(0);
  await expect(stoppedThreadMessageTexts(testApp(), threadId)).resolves.toEqual(
    [
      expect.stringContaining("Check again."),
      expect.stringContaining("Check once."),
    ],
  );
});
