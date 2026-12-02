import { afterEach, expect, it, vi } from "vitest";
import { messageChildAgent } from "@/chat/child-agents/create";
import { getConversationStoppedAtMs } from "@/chat/conversations/stop-state";
import { loadTurnConversationNotes } from "@/chat/conversations/notes";
import { stopConversation } from "@/chat/conversations/stop";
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
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { guardianMessages } from "@/chat/guardian/request";
import {
  createConversationId,
  recordWebConversationActivity,
} from "@/chat/conversations/web-input";
import { readTurnWatch } from "@/chat/events/turn-watch";
import { findActorIdentityId } from "@/chat/identities/actor";
import {
  claimConversationAttempt,
  ensureConversationWake,
  getConversationWorkState,
  releaseConversationWork,
  startConversationWork,
} from "@/chat/task-execution/store";
import {
  createConversationFixture,
  createConversationWebHarness,
  heldInputNoteTexts,
} from "../fixtures/conversation";
import { runTestHeartbeat } from "../fixtures/conversation-work";
import { context, execute } from "../fixtures/event-automations";
import {
  spawnInput,
  loadTurnEvents,
  spawnChildAgent,
} from "../fixtures/child-agents";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// Timer heartbeat coverage lives here because heartbeat.test.ts is at its file limit.
afterEach(async () => {
  vi.restoreAllMocks();
});

async function timerConversation() {
  const fixture = await createConversationWebHarness(testApp());
  const conversationId = createConversationId({
    actorEmail: fixture.actor.email,
    idempotencyKey: crypto.randomUUID(),
  });
  await recordWebConversationActivity(testApp(), {
    actor: fixture.actor,
    conversationId,
    conversationStore: fixture.conversationStore,
    nowMs: Date.now(),
  });
  const toolContext = { ...context(testApp()), conversationId };
  const tools = {
    listWatches: createListWatchesTool(toolContext),
    stopWatchingResources: createStopWatchingResourcesTool(toolContext),
    watchTimer: createWatchTimerTool(toolContext),
  };
  return { ...fixture, conversationId, tools };
}

// A Watch Turn serves the instruction that set it (`follows-instruction`).
it("gives a timer Turn's Guardian the creator's lines and the intent", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const { actor, conversationStore, queue } =
    await createConversationFixture(testApp());
  const conversationId = createConversationId({
    actorEmail: actor.email,
    idempotencyKey: "timer-creator",
  });
  await recordWebConversationActivity(testApp(), {
    actor,
    conversationId,
    conversationStore,
    nowMs: clock(),
  });
  const request = "watch the export deploy and tell me when it lands";
  // The person's request, saved by the Turn that set the timer.
  await testApp().stores.events.append(conversationId, [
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
    conversationId,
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
  const pending = (await getConversationWorkState({
    conversationId,
    state: testApp().state,
  }))!.execution.pendingMessages;
  const watch = readTurnWatch(
    pending.filter((message) => message.source === "event"),
  );
  expect(watch?.creator).toEqual({ actor });

  const messages = guardianMessages({
    context: {
      actor: { platform: "system", name: "event" },
      conversationId,
      destination: { platform: "local", conversationId },
      source: { kind: "event" } as never,
      userIntent: "",
      watch: watch!,
    },
    input: {},
    rootConversation: await readRootConversation(testApp(), {
      actor: watch!.creator.actor,
      conversationId,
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
  const { conversationId, tools, queue, drain, historyTexts, agentRuns } =
    await timerConversation();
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
    expect.objectContaining({ conversationId, delayMs: 30_000 }),
  ]);
  const work = await getConversationWorkState({
    state: testApp().state,
    conversationId,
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

  // A tool replay does not rearm a completed timer; the cancelled one stays quiet.
  clock.mockReturnValue(clock() + 120_000);
  expect(await execute(tools["watchTimer"]!, input, "timer-1")).toEqual(timer);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  expect(
    (
      await getConversationWorkState({
        state: testApp().state,
        conversationId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);
  expect(await takeDueTimerWatches(testApp(), clock())).toEqual([]);
  await drain();
  expect(agentRuns).toHaveLength(1);
  // The timer Turn stays system-acted but can use the creator's grants.
  expect(agentRuns[0]!.credentialContext).toEqual({
    actor: { platform: "system", name: "event" },
    subject: expect.objectContaining({
      type: "user",
      userId: "U123",
      allowedWhen: "timer-watch",
      binding: expect.objectContaining({
        conversationId,
        watchId: timer.id,
      }),
    }),
  });
  expect(await historyTexts(conversationId)).toContain(
    "Conversation request complete.",
  );
});

it("recovers an abandoned claim and a failed queue send without duplicating input", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const { conversationId, tools, queue } = await timerConversation();
  const timer = (await execute(
    tools["watchTimer"]!,
    { after_ms: 1, intent: "Check once." },
    "timer-retry",
  )) as { id: string };
  clock.mockReturnValue(clock() + 1);
  expect(await takeDueTimerWatches(testApp(), clock())).toMatchObject([
    { id: timer.id },
  ]);
  // A second heartbeat cannot claim work while its lease is live.
  expect(await takeDueTimerWatches(testApp(), clock())).toEqual([]);
  clock.mockReturnValue(clock() + 120_000);
  queue.rejectSends();
  await expect(
    runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue }),
  ).rejects.toThrow("Timer Watch delivery failed");
  expect(
    (
      await getConversationWorkState({
        state: testApp().state,
        conversationId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);
  queue.allowSends();
  clock.mockReturnValue(clock() + 120_000);
  await runTestHeartbeat(testApp(), queue, clock());
  expect(
    (
      await getConversationWorkState({
        state: testApp().state,
        conversationId,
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
      await getConversationWorkState({
        state: testApp().state,
        conversationId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);
});

it("saves timers of a stopped root to its transcript until a person writes", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerConversation();
  const { conversationId, tools, queue, drain, agentRuns } = fixture;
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
      await getConversationWorkState({
        state: testApp().state,
        conversationId,
      })
    )?.execution.pendingMessages,
  ).toHaveLength(1);

  // While the root is stopped, an event that already arrived, a later one,
  // and one of a watch set after the stop are saved to the transcript and
  // start no Turn. The watches stay as they are.
  await stopConversation(testApp(), { conversationId, queue });
  await expect(
    getConversationStoppedAtMs(testApp(), conversationId),
  ).resolves.toBe(clock());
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
  const saved = (await heldInputNoteTexts(testApp(), conversationId)).join(
    "\n",
  );
  expect(saved).toContain("Check the deployment.");
  expect(saved).toContain("Check much later.");
  expect(saved).toContain("Check after the stop.");
  await expect(fixture.status(conversationId)).resolves.toBe("stopped");

  // A person's message ends the stop. Its Turn reads the held Events, and
  // the next timer starts a Turn.
  await fixture.continue({
    conversationId,
    idempotencyKey: "after-stop",
    message: "Keep watching.",
  });
  await drain();
  expect(agentRuns).toHaveLength(1);
  // The held Events reach the Turn as Conversation notes, not as Turn input
  // or thread context.
  const { context: threadContext, inputs } = agentRuns[0]!.instruction;
  expect(threadContext).toBeUndefined();
  expect(inputs?.map((input) => input.kind)).toEqual(["person"]);
  expect(JSON.stringify(inputs)).toContain("Keep watching.");
  const notes = await loadTurnConversationNotes(testApp(), {
    conversationId,
    turnId: agentRuns[0]!.turnId,
  });
  expect(notes).toHaveLength(3);
  expect(notes.join("\n")).toContain("Check much later.");
  await expect(fixture.status(conversationId)).resolves.toBe("idle");
  await expect(
    getConversationStoppedAtMs(testApp(), conversationId),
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
  const fixture = await timerConversation();
  const { conversationId, tools, queue, drain, agentRuns } = fixture;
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
      conversationId,
      events: ["deployment.succeeded"],
      expiresAtMs: clock() + 3_600_000,
      identifier: "prj_junior:production",
      intent: "Report deploy results.",
      label: "Vercel deployment junior-prod",
      namespace: "vercel",
      resourceType: "deployment",
    });
  await deployWatch();

  // The stop drops a person's message that is still queued. That message
  // does not end the stop.
  await fixture.continue({
    conversationId,
    idempotencyKey: "before-stop",
    message: "Are you there?",
  });
  clock.mockReturnValue(clock() + 1_000);
  await expect(
    stopConversation(testApp(), { conversationId, queue }),
  ).resolves.toMatchObject({ status: "requested" });
  await drain();
  expect(agentRuns).toHaveLength(0);
  clock.mockReturnValue(clock() + 600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(0);
  expect(await heldInputNoteTexts(testApp(), conversationId)).toEqual([
    expect.stringContaining("Check the deployment."),
  ]);

  // A watch re-created on the same resource after the stop is held too.
  // Each held Event is saved when it arrives, so it forms no batch.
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
  expect(await heldInputNoteTexts(testApp(), conversationId)).toEqual([
    expect.stringContaining("Check the deployment."),
    expect.stringContaining("Deploy succeeded."),
    expect.stringContaining("Check again later."),
  ]);
});

it("saves a stopped child's timers until a person writes to its root", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  // The root needs a Destination for its child, so start it with a message.
  const fixture = await timerConversation();
  const { agentRuns, conversationStore, drain, queue, state } = fixture;
  const { conversationId } = await fixture.start({
    idempotencyKey: "root-with-child",
    message: "Start a child.",
  });
  await drain();
  const child = await spawnChildAgent(testApp(), {
    conversationStore,
    idempotencyKey: "child-with-timers",
    parentConversationId: conversationId,
    queue,
    state,
  });
  const childTools = {
    watchTimer: createWatchTimerTool({
      ...context(testApp()),
      conversationId: child.childConversationId,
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

  // A person's stop of the root also stops the child, so its timer is
  // saved to its transcript and starts no Turn.
  clock.mockReturnValue(clock() + 1_000);
  await stopConversation(testApp(), { conversationId, queue });
  await drain();
  await expect(
    getConversationStoppedAtMs(testApp(), child.childConversationId),
  ).resolves.toBe(clock());
  clock.mockReturnValue(clock() + 120_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(1);
  expect(
    await heldInputNoteTexts(testApp(), child.childConversationId),
  ).toEqual([expect.stringContaining("Check soon.")]);

  // A person's message to the root ends the stop of the child too, so its
  // next timer starts the child.
  clock.mockReturnValue(clock() + 1_000);
  await fixture.continue({
    conversationId,
    idempotencyKey: "after-root-stop",
    message: "Keep going.",
  });
  await drain();
  await expect(
    getConversationStoppedAtMs(testApp(), child.childConversationId),
  ).resolves.toBeUndefined();
  clock.mockReturnValue(clock() + 600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(
    agentRuns
      .filter((run) => run.conversationId === child.childConversationId)
      .map((run) => run.source.kind),
  ).toEqual(["event"]);

  // A person's stop of only the child stays in effect when a person writes
  // to the root, because the root itself was not stopped.
  await stopConversation(testApp(), {
    conversationId: child.childConversationId,
    queue,
  });
  await drain();
  clock.mockReturnValue(clock() + 1_000);
  await fixture.continue({
    conversationId,
    idempotencyKey: "after-child-stop",
    message: "Carry on.",
  });
  await drain();
  await expect(
    getConversationStoppedAtMs(testApp(), child.childConversationId),
  ).resolves.toBeDefined();
  clock.mockReturnValue(clock() + 3_600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(
    agentRuns.filter((run) => run.conversationId === child.childConversationId),
  ).toHaveLength(1);
  expect(
    await heldInputNoteTexts(testApp(), child.childConversationId),
  ).toEqual([
    expect.stringContaining("Check soon."),
    expect.stringContaining("Check much later."),
  ]);

  // New work from its parent ends the stop of the child, so its next timer
  // starts it.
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
      childConversationId: child.childConversationId,
      idempotencyKey: "parent-message",
      input: "Keep watching.",
      parentConversationId: conversationId,
      parentToolCallId: "parent-message",
      parentTurnId: "parent-message",
    },
    { conversationStore, queue, state },
  );
  await drain();
  await expect(
    getConversationStoppedAtMs(testApp(), child.childConversationId),
  ).resolves.toBeUndefined();
  clock.mockReturnValue(clock() + 600_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(
    agentRuns
      .filter((run) => run.conversationId === child.childConversationId)
      .slice(1)
      .map((run) => run.source.kind),
  ).toEqual(["parent_message", "event"]);
});

it("runs a timer on a root whose last Turn failed", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerConversation();
  const { conversationId, tools, queue, drain, agentRuns } = fixture;
  for (const [index, intent] of ["Check once.", "Check again."].entries()) {
    await execute(
      tools["watchTimer"]!,
      { after_ms: 60_000 * (index + 1) * 10, intent },
      `timer-${index}`,
    );
  }
  // The model has one reply, so the first timer Turn completes and the
  // second fails.
  for (let turn = 0; turn < 2; turn += 1) {
    clock.mockReturnValue(clock() + 600_000);
    await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
    clock.mockReturnValue(clock() + 120_000);
    await drain();
  }
  expect(agentRuns).toHaveLength(2);
  expect(
    (await loadTurnEvents(testApp(), conversationId)).at(-1)?.data,
  ).toMatchObject({
    type: "turn_failed",
  });

  // Only a stop holds automated input, so a timer after the failure starts a
  // Turn.
  await execute(
    tools["watchTimer"]!,
    { after_ms: 60_000, intent: "Check after the failure." },
    "timer-after-failure",
  );
  clock.mockReturnValue(clock() + 60_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);
  await drain();
  expect(agentRuns).toHaveLength(3);
  expect(agentRuns[2]!.source).toMatchObject({ kind: "event" });
  await expect(heldInputNoteTexts(testApp(), conversationId)).resolves.toEqual(
    [],
  );
});

it("holds a timer that arrives while a stop of its root runs", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerConversation();
  const { conversationId, tools, queue, drain, agentRuns } = fixture;
  await execute(
    tools["watchTimer"]!,
    { after_ms: 60_000, intent: "Check the deployment." },
    "timer-1",
  );
  clock.mockReturnValue(clock() + 60_000);
  await runTimerWatchHeartbeat(testApp(), { nowMs: clock(), queue });
  clock.mockReturnValue(clock() + 120_000);

  // The stop and the delivery of the timer Event race. The Event is held
  // either way: saved once, with nothing left to run.
  await Promise.all([
    stopConversation(testApp(), { conversationId, queue }),
    drain(),
  ]);
  await drain();
  expect(agentRuns).toHaveLength(0);
  await expect(heldInputNoteTexts(testApp(), conversationId)).resolves.toEqual([
    expect.stringContaining("Check the deployment."),
  ]);
  expect(
    (
      await getConversationWorkState({
        state: testApp().state,
        conversationId,
      })
    )?.execution.pendingMessages,
  ).toEqual([]);
});

it("leaves a running attempt's timer to its Turn when a stop holds the rest", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const fixture = await timerConversation();
  const { agentRuns, conversationId, drain, tools, queue, state } = fixture;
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
      await getConversationWorkState({
        state: testApp().state,
        conversationId,
      })
    )?.execution.pendingMessages ?? [];
  const [running, waiting] = await pending();
  expect(running && waiting).toBeTruthy();

  // A worker starts an attempt with the first timer, then a person stops
  // the root before that Turn saves its input.
  const lease = await startConversationWork(testApp(), {
    conversationId,
    state,
  });
  if (lease.status !== "acquired") throw new Error("Expected a lease");
  await expect(
    claimConversationAttempt({
      conversationId,
      inboundMessageIds: [running!.inboundMessageId],
      leaseToken: lease.leaseToken,
      state,
    }),
  ).resolves.toEqual({ status: "claimed" });
  await stopConversation(testApp(), { conversationId, queue });

  // The Turn saves the running timer. The stop holds only the waiting one.
  expect(await pending()).toEqual([running]);
  await expect(heldInputNoteTexts(testApp(), conversationId)).resolves.toEqual([
    expect.stringContaining("Check again."),
  ]);

  // The attempt ends without saving its timer. The next worker holds it and
  // starts no Turn.
  await releaseConversationWork(testApp(), {
    conversationId,
    leaseToken: lease.leaseToken,
    state,
  });
  await ensureConversationWake(testApp(), {
    conversationId,
    idempotencyKey: "after-attempt",
    queue,
    replaceExistingWake: true,
    state,
  });
  await drain();
  expect(await pending()).toEqual([]);
  expect(agentRuns).toHaveLength(0);
  await expect(heldInputNoteTexts(testApp(), conversationId)).resolves.toEqual([
    expect.stringContaining("Check again."),
    expect.stringContaining("Check once."),
  ]);
});
