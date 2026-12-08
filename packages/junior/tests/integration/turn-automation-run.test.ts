// An Automation run's Turn on the core Turn engine, from its dispatch to the
// end of its Turn. Only the model and the reply's Delivery are fakes.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { JsonObject } from "@earendil-works/pi-ai";
import type { TaskOutcome } from "@sentry/junior-plugin-api";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  getDispatchConversationId,
  getDispatchIdForConversation,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import { createOrGetDispatch } from "@/chat/agent-dispatch/store";
import { enqueueAgentDispatch } from "@/chat/agent-dispatch/work";
import { createSqlConversationEventStore } from "@/conversations/sql/history";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { publishTurnSettled } from "@/turn-steps/turn-settled";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import { DeliveryRetryableError } from "@/delivery/deliver";
import { juniorTurnOutbox, juniorTurns } from "@/db/schema";
import {
  compat__hasWrittenTurnEnd,
  compat__writeTurnEnded,
} from "@/delivery/compat__turn-ended";
import { setModelReplies } from "../fixtures/ai-emulator";
import {
  agentDispatchTestDestination,
  createAgentDispatchTestRecord,
} from "../fixtures/agent-dispatch";
import { patchConfig } from "../fixtures/config";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import { useAppContext } from "../fixtures/app-context";
import { installTestSkills } from "../fixtures/skill-dirs";
import {
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { sweepTurnsOf } from "../fixtures/turn-sweep";

const testApp = useAppContext();

const DIGEST_THREAD = {
  platform: "slack",
  teamId: "T123",
  channelId: "C111",
  threadTs: "1700000000.000100",
} as const;
const DIGEST_CHANNEL = {
  platform: "slack",
  teamId: "T123",
  channelId: "C222",
} as const;

function sendMessage(destination: TaskOutcome["destination"]): TaskOutcome {
  return { action: "send_message", destination };
}

function call(name: string, args: JsonObject = {}) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: args, id: `call-${name}` }],
  });
}

// Starts a dispatch whose Turn answers with `answers`, `reply` by default,
// and returns its Conversation. The test delivers its queue messages.
async function startDispatch(
  harness: TurnHarness,
  outcomes: TaskOutcome[] | undefined,
  answers: Parameters<typeof setModelReplies>[0] = [
    call("reply", { text: "The digest." }),
  ],
  source?: Parameters<typeof createAgentDispatchTestRecord>[3],
): Promise<string> {
  const app = patchConfig(testApp(), { turnEngine: "core" });
  await setModelReplies(answers);
  const dispatch = await createAgentDispatchTestRecord(
    app,
    randomUUID(),
    undefined,
    source,
    undefined,
    undefined,
    outcomes,
  );
  await enqueueAgentDispatch(harness.withAppQueue(app), dispatch, {
    queue: createConversationWorkQueueTestAdapter(),
  });
  return getDispatchConversationId(dispatch);
}

// Runs a dispatch to its end, as `startDispatch` starts it.
async function runDispatch(
  harness: TurnHarness,
  ...args: Parameters<typeof startDispatch> extends [unknown, ...infer Rest]
    ? Rest
    : never
): Promise<string> {
  const conversationId = await startDispatch(harness, ...args);
  await harness.runUntilIdle();
  return conversationId;
}

// The run's one Turn and whether main's end event of it is written.
async function runTurnEnd(conversationId: string) {
  const [turn] = await testApp()
    .sql.db()
    .select({ turnId: juniorTurns.id, endHandledAt: juniorTurns.endHandledAt })
    .from(juniorTurns)
    .where(eq(juniorTurns.conversationId, conversationId));
  return {
    handled: turn!.endHandledAt !== null,
    written: await compat__hasWrittenTurnEnd(
      { executor: testApp().sql },
      { conversationId, turnId: turn!.turnId },
    ),
  };
}

async function outboxStates(conversationId: string) {
  const rows = await testApp()
    .sql.db()
    .select({
      destinationKey: juniorTurnOutbox.destinationKey,
      state: juniorTurnOutbox.state,
    })
    .from(juniorTurnOutbox)
    .where(eq(juniorTurnOutbox.conversationId, conversationId));
  return rows.sort((a, b) =>
    (a.destinationKey ?? "").localeCompare(b.destinationKey ?? ""),
  );
}

function dispatchOf(conversationId: string) {
  return getDispatchRecord(
    testApp(),
    getDispatchIdForConversation(conversationId)!,
  );
}

async function turnEnds(conversationId: string) {
  const history = await createSqlConversationEventStore(
    testApp().sql,
    testApp().state,
  ).loadCurrentHistory(conversationId);
  return history.flatMap(({ data }) =>
    data.type === "turn_completed" || data.type === "turn_failed" ? [data] : [],
  );
}

async function replyMessages(conversationId: string) {
  const history = await createSqlConversationEventStore(
    testApp().sql,
    testApp().state,
  ).loadCurrentHistory(conversationId);
  return history.flatMap(({ data }) =>
    data.type === "message" && data.role === "assistant" ? [data] : [],
  );
}

async function toolResults(conversationId: string) {
  const history = await createSqlConversationEventStore(
    testApp().sql,
    testApp().state,
  ).loadCurrentHistory(conversationId);
  return history.flatMap(({ data }) =>
    data.type === "tool_result" ? [data] : [],
  );
}

describe("an Automation run's dispatch Turn on core", () => {
  async function harness() {
    const created = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
    });
    onTestFinished(() => created.close());
    return created;
  }

  it("does not post its final text", async () => {
    const run = await harness();
    const app = patchConfig(testApp(), { turnEngine: "core" });
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Digest posted." }),
    ]);
    const dispatch = await createAgentDispatchTestRecord(app, randomUUID());

    await enqueueAgentDispatch(run.withAppQueue(app), dispatch, {
      queue: createConversationWorkQueueTestAdapter(),
    });
    await run.runUntilIdle();

    expect(run.sends()).toEqual([]);
  });

  it("posts its `reply` to each outcome and writes one message", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);

    expect(run.sends()).toEqual([
      { text: "The digest.", destination: DIGEST_THREAD },
      { text: "The digest.", destination: DIGEST_CHANNEL },
    ]);
    // Compat: as main, one message, with the last outcome's post.
    await expect(replyMessages(conversationId)).resolves.toEqual([
      expect.objectContaining({
        text: "The digest.",
        meta: expect.objectContaining({ slackTs: "message-2" }),
      }),
    ]);
  });

  it("posts once to two outcomes in the same thread", async () => {
    const run = await harness();

    await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage({ ...DIGEST_THREAD }),
    ]);

    expect(run.sends()).toEqual([
      { text: "The digest.", destination: DIGEST_THREAD },
    ]);
  });

  // The posts keep the run's outcome order, and each row is sent once.
  async function expectEachRowSentOnce(run: TurnHarness, id: string) {
    await run.runUntilIdle();
    expect(run.sends().map((send) => send.destination)).toEqual([
      DIGEST_THREAD,
      DIGEST_CHANNEL,
    ]);
    await expect(outboxStates(id)).resolves.toEqual([
      { destinationKey: "slack:T123:C111:1700000000.000100", state: "sent" },
      { destinationKey: "slack:T123:C222:", state: "sent" },
    ]);
  }

  it("sends the run's answer and main's end before it settles the dispatch", async () => {
    const run = await harness();
    const id = await startDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);
    await run.queue.runUntilIdle(TURN_WAKE_TOPIC);

    await run.queue.deliverNext(TURN_ENDED_TOPIC);
    await expect(runTurnEnd(id)).resolves.toEqual({
      handled: true,
      written: true,
    });
    await expect(dispatchOf(id)).resolves.toMatchObject({ status: "pending" });

    await run.queue.deliverNext(TURN_SETTLED_TOPIC, "automations");
    await expect(dispatchOf(id)).resolves.toMatchObject({
      status: "completed",
      resultMessageTs: "message-2",
    });
    await expectEachRowSentOnce(run, id);
  });

  it("settles the dispatch after main's end when the Turn-settled message comes first", async () => {
    const run = await harness();
    const id = await startDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);
    await run.queue.runUntilIdle(TURN_WAKE_TOPIC);
    const [turn] = await testApp()
      .sql.db()
      .select({ turnId: juniorTurns.id })
      .from(juniorTurns)
      .where(eq(juniorTurns.conversationId, id));

    await publishTurnSettled(run.engineCtx, {
      conversationId: id,
      turnId: turn!.turnId,
    });
    await run.queue.deliverNext(TURN_SETTLED_TOPIC, "automations");
    await expect(dispatchOf(id)).resolves.toMatchObject({ status: "pending" });

    await run.queue.deliverNext(TURN_ENDED_TOPIC);
    await run.advanceTime(10);
    await run.runUntilIdle();
    await expect(dispatchOf(id)).resolves.toMatchObject({
      status: "completed",
      resultMessageTs: "message-2",
    });
    await expectEachRowSentOnce(run, id);
  });

  it("settles the dispatch once the sweep resends a Turn-ended message whose last try could not send the Turn-settled message", async () => {
    const run = await harness();
    const id = await startDispatch(run, [sendMessage(DIGEST_THREAD)]);
    await run.queue.runUntilIdle(TURN_WAKE_TOPIC);
    const [turn] = await testApp()
      .sql.db()
      .update(juniorTurns)
      // The next try of the Turn-ended work is its last.
      .set({ endHandleAttempts: 100 })
      .where(eq(juniorTurns.conversationId, id))
      .returning({ turnId: juniorTurns.id });
    const send = run.queue.send.bind(run.queue);
    const refuseSettled = vi
      .spyOn(run.queue, "send")
      .mockImplementation((topic, ...rest) =>
        topic === TURN_SETTLED_TOPIC
          ? Promise.reject(new Error("The queue is unreachable"))
          : send(topic, ...rest),
      );
    await run.queue.deliverNext(TURN_ENDED_TOPIC);
    refuseSettled.mockRestore();
    // Then the queue gives up on the Turn-ended message.
    run.queue.drop(TURN_ENDED_TOPIC);
    await expect(runTurnEnd(id)).resolves.toEqual({
      handled: false,
      written: true,
    });
    await expect(dispatchOf(id)).resolves.toMatchObject({ status: "pending" });

    await testApp()
      .sql.db()
      .update(juniorTurns)
      .set({ endPublishedAt: sql`now() - make_interval(mins => 10)` })
      .where(eq(juniorTurns.id, turn!.turnId));
    await expect(sweepTurnsOf(run, [turn!.turnId])).resolves.toMatchObject({
      ends: [turn!.turnId],
    });
    await run.runUntilIdle();

    await expect(runTurnEnd(id)).resolves.toEqual({
      handled: true,
      written: true,
    });
    await expect(dispatchOf(id)).resolves.toMatchObject({
      status: "completed",
      resultMessageTs: "message-1",
    });
    expect(run.sends().map((sent) => sent.destination)).toEqual([
      DIGEST_THREAD,
    ]);
  });

  it("fails the dispatch when the Turn-ended work never recorded its reply", async () => {
    const run = await harness();
    const id = await startDispatch(run, [sendMessage(DIGEST_THREAD)]);
    await run.queue.runUntilIdle(TURN_WAKE_TOPIC);
    const [turn] = await testApp()
      .sql.db()
      .select({ turnId: juniorTurns.id })
      .from(juniorTurns)
      .where(eq(juniorTurns.conversationId, id));
    const message = { conversationId: id, turnId: turn!.turnId };

    // Stands in for a last try that failed before it added the reply's rows.
    await compat__writeTurnEnded(run.engineCtx, message, "junior", "fail");
    await publishTurnSettled(run.engineCtx, message);
    await run.queue.deliverNext(TURN_SETTLED_TOPIC, "automations");

    expect(run.sends()).toEqual([]);
    await expect(dispatchOf(id)).resolves.toMatchObject({
      status: "failed",
      errorMessage: "Automation run's reply was not posted.",
    });
  });

  it("posts no later outcome while another delivery holds the first outcome's stream", async () => {
    const run = await harness();
    const id = await startDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);
    await run.queue.runUntilIdle(TURN_WAKE_TOPIC);
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held!: () => void;
    const lockHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holder = run.engineCtx.executor.withLock(
      `junior:delivery:${id}:slack:T123:C111:1700000000.000100`,
      async () => {
        held();
        await released;
      },
    );
    await lockHeld;

    await run.queue.deliverNext(TURN_ENDED_TOPIC);
    expect(run.sends()).toEqual([]);

    release();
    await holder;
    await run.advanceTime(10);
    await expectEachRowSentOnce(run, id);
  });

  it("still posts to the other outcomes when one post fails", async () => {
    const run = await harness();
    run.failNextSend(new Error("channel_not_found"));

    const conversationId = await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);

    expect(run.sends().map((send) => send.destination)).toEqual([
      DIGEST_THREAD,
      DIGEST_CHANNEL,
    ]);
    await expect(outboxStates(conversationId)).resolves.toEqual([
      { destinationKey: "slack:T123:C111:1700000000.000100", state: "failed" },
      { destinationKey: "slack:T123:C222:", state: "sent" },
    ]);
    await expect(replyMessages(conversationId)).resolves.toEqual([
      expect.objectContaining({
        meta: expect.objectContaining({ slackTs: "message-2" }),
      }),
    ]);
  });

  it("posts to the other outcomes while one outcome's post waits for its retry", async () => {
    const run = await harness();
    run.failNextSend(new DeliveryRetryableError("Slack is unavailable"));

    const conversationId = await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);

    await expect(outboxStates(conversationId)).resolves.toEqual([
      { destinationKey: "slack:T123:C111:1700000000.000100", state: "pending" },
      { destinationKey: "slack:T123:C222:", state: "sent" },
    ]);
    // Its dispatch settles after the post that waits.
    await expect(dispatchOf(conversationId)).resolves.not.toMatchObject({
      status: "completed",
    });
    await run.advanceTime(60);
    // The harness moves only its own Conversation's retry times.
    await testApp()
      .sql.db()
      .update(juniorTurnOutbox)
      .set({
        nextAttemptAt: sql`${juniorTurnOutbox.nextAttemptAt} - interval '60 seconds'`,
      })
      .where(eq(juniorTurnOutbox.conversationId, conversationId));
    await run.runUntilIdle();
    expect(run.sends().map((send) => send.destination)).toEqual([
      DIGEST_THREAD,
      DIGEST_CHANNEL,
      DIGEST_THREAD,
    ]);
    await expect(outboxStates(conversationId)).resolves.toEqual([
      { destinationKey: "slack:T123:C111:1700000000.000100", state: "sent" },
      { destinationKey: "slack:T123:C222:", state: "sent" },
    ]);
    // Compat: one message, once its last post settles.
    await expect(replyMessages(conversationId)).resolves.toHaveLength(1);
    await expect(dispatchOf(conversationId)).resolves.toMatchObject({
      status: "completed",
      resultMessageTs: "message-2",
    });
  });

  it("posts to the dispatch's Destination for a record with no outcomes", async () => {
    const run = await harness();

    await runDispatch(run, undefined);

    expect(run.sends()).toEqual([
      { text: "The digest.", destination: agentDispatchTestDestination },
    ]);
  });

  it("posts nothing for a run with no outcomes to send", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, []);

    expect(run.sends()).toEqual([]);
    await expect(outboxStates(conversationId)).resolves.toEqual([]);
  });
});

describe("an Automation run's dispatch outcome on core", () => {
  async function harness() {
    const created = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
    });
    onTestFinished(() => created.close());
    return created;
  }

  it("completes with its `reply`'s last post as the result message", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);

    await expect(dispatchOf(conversationId)).resolves.toMatchObject({
      status: "completed",
      resultMessageTs: "message-2",
    });
  });

  it("completes a run that answers `noReply`", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, undefined, [call("noReply")]);

    expect(run.sends()).toEqual([]);
    const dispatch = await dispatchOf(conversationId);
    expect(dispatch).toMatchObject({ status: "completed" });
    expect(dispatch?.resultMessageTs).toBeUndefined();
  });

  it("blocks a run with its `reportBlocked` reason, once", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, undefined, [
      call("reportBlocked", { missing: "A GitHub account is not connected." }),
    ]);
    const blocked = await dispatchOf(conversationId);

    expect(run.sends()).toEqual([]);
    expect(blocked).toMatchObject({
      status: "blocked",
      errorMessage: "A GitHub account is not connected.",
    });
    // The host's end work checks back for the run's end, which the run's
    // answer consumer wrote after the host's first try.
    await run.advanceTime(10);
    await run.runUntilIdle();
    // A Turn-ended message that comes again leaves the outcome as it is.
    const [ended] = run.queue.delivered(TURN_ENDED_TOPIC);
    await run.queue.send(TURN_ENDED_TOPIC, ended!.payload);
    await run.runUntilIdle();
    await expect(dispatchOf(conversationId)).resolves.toEqual(blocked);
    // Compat: both consumer groups got it again, and main's end is written
    // once.
    await expect(turnEnds(conversationId)).resolves.toEqual([
      expect.objectContaining({ type: "turn_completed" }),
    ]);
  });

  it("fails a run that ends without an answer", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, undefined, [
      createAssistantMessage({ type: "text", text: "Digest posted." }),
      createAssistantMessage({ type: "text", text: "Digest posted." }),
    ]);

    await expect(dispatchOf(conversationId)).resolves.toMatchObject({
      status: "failed",
      errorMessage: "Automation run ended without an answer.",
    });
  });

  it("loads the manual-only skill that its Automation names", async () => {
    const skills = await installTestSkills(testApp(), [
      {
        name: "weather-lookup",
        description: "Look up the weather.",
        body: "Report the weather.",
        disableModelInvocation: true,
      },
    ]);
    onTestFinished(skills.remove);
    const run = await createTurnHarness(skills.app, {
      tools: hostTurnTools(skills.app),
    });
    onTestFinished(() => run.close());
    const app = patchConfig(skills.app, { turnEngine: "core" });
    await setModelReplies([
      call("loadSkill", { skill_name: "weather-lookup" }),
      call("reply", { text: "Sunny in Vienna." }),
    ]);
    const { record } = await createOrGetDispatch(app, {
      nowMs: Date.now(),
      options: {
        destination: agentDispatchTestDestination,
        destinationVisibility: "private",
        idempotencyKey: randomUUID(),
        input: "Run the $weather-lookup skill.",
        skill: "weather-lookup",
        source: { kind: "scheduled_automation" },
      },
      plugin: "scheduler",
    });

    await enqueueAgentDispatch(run.withAppQueue(app), record, {
      queue: createConversationWorkQueueTestAdapter(),
    });
    await run.runUntilIdle();

    const conversationId = getDispatchConversationId(record);
    await expect(dispatchOf(conversationId)).resolves.toMatchObject({
      status: "completed",
    });
    expect(await toolResults(conversationId)).toContainEqual(
      expect.objectContaining({ toolCallId: "call-loadSkill", isError: false }),
    );
  });

  it("completes a plugin dispatch with its sent reply as the result message", async () => {
    const run = await harness();

    const conversationId = await runDispatch(
      run,
      undefined,
      [createAssistantMessage({ type: "text", text: "Triaged." })],
      { kind: "plugin_dispatch" },
    );

    expect(run.sends().map((send) => send.text)).toEqual(["Triaged."]);
    await expect(dispatchOf(conversationId)).resolves.toMatchObject({
      status: "completed",
      resultMessageTs: "message-1",
    });
  });
});
