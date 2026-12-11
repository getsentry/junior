import { randomUUID } from "node:crypto";
import {
  exactDestinationKey,
  type Destination,
} from "@sentry/junior-plugin-api";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimTurn, createTurn, TURN_PRIORITY } from "@/core/turn/state";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { juniorTurnInbox, juniorTurnOutbox, juniorTurns } from "@/db/schema";
import { compat__wakeCoreAfterMainRun } from "@/chat/task-execution/compat__core-exclusion";
import {
  completeThreadWork,
  requestThreadWork,
  startThreadWork,
} from "@/chat/task-execution/store";
import { turnEndTasksConsumer } from "@/turn-steps/turn-end-tasks";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { signInCallReply, waitTool } from "../fixtures/turn-engine";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
import { sweepTurnsOf } from "../fixtures/turn-sweep";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { useLogRecords } from "../fixtures/logging";

const testApp = useAppContext();
const records = useLogRecords();

/** The Turns that each of main's requeue events names, by event. */
function mainRequeues() {
  const events = [
    "conversation.work.pending.requeued",
    "conversation.work.lease_expired.requeued",
  ];
  return records
    .filter((record) => events.includes(record.eventName))
    .map((record) => ({
      event: record.eventName,
      turnId: record.attributes["app.turn.id"],
      level: record.level,
      engine: record.attributes["app.turn.engine"],
    }));
}

// The sweep is the last resort for a Turn or a reply whose queue message was
// lost. Each test loses a message the way a crash or the queue does, then
// lets time pass in the database, because the sweep only takes work that
// stayed stalled.
describe("Turn sweep", () => {
  let harness: TurnHarness;

  beforeEach(async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.close();
  });

  const db = () => harness.engineCtx.executor.db();

  async function onlyTurn() {
    const [turn] = await db()
      .select()
      .from(juniorTurns)
      .where(eq(juniorTurns.conversationId, harness.conversationId));
    return turn!;
  }

  /** Moves a Turn's times back, as if it had waited that long. */
  async function age(turnId: string, minutes: number) {
    const ago = sql`now() - make_interval(mins => ${minutes})`;
    await db()
      .update(juniorTurns)
      .set({
        updatedAt: ago,
        leaseExpiresAt: sql`case when ${juniorTurns.state} = 'running' then ${ago} end`,
      })
      .where(eq(juniorTurns.id, turnId));
  }

  /** Moves the times of this Conversation's outbox rows and Turn ends back. */
  async function ageReplies(minutes: number) {
    const ago = sql`now() - make_interval(mins => ${minutes})`;
    await db()
      .update(juniorTurnOutbox)
      .set({ createdAt: ago, updatedAt: ago })
      .where(eq(juniorTurnOutbox.conversationId, harness.conversationId));
    await db()
      .update(juniorTurns)
      .set({ endedAt: ago })
      .where(eq(juniorTurns.conversationId, harness.conversationId));
  }

  const sweep = (turnIds: string[]) => sweepTurnsOf(harness, turnIds);

  /** Runs one Turn to its end while the queue loses its Turn-ended messages. */
  async function replyWithoutDelivery(text: string, destination?: Destination) {
    await setModelReplies([createAssistantMessage({ type: "text", text })]);
    const send = harness.queue.send.bind(harness.queue);
    // Injected fault: the queue takes the Turn-ended message and loses it.
    const lose = vi
      .spyOn(harness.queue, "send")
      .mockImplementation((topic, payload, options) =>
        topic === TURN_ENDED_TOPIC
          ? Promise.resolve({})
          : send(topic, payload, options),
      );
    const { turnId } = await harness.send({
      text: "How many Turns?",
      ...(destination && { destination }),
    });
    await harness.runUntilIdle();
    lose.mockRestore();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    return turnId;
  }

  /**
   * Records the Turn's end work finished with its reply still pending, as
   * the work's last try does, so the Conversation's next Turn can start.
   */
  async function giveUpEndWork(turnId: string) {
    await db()
      .update(juniorTurns)
      .set({ endHandledAt: sql`now()` })
      .where(eq(juniorTurns.id, turnId));
  }

  /** Leaves the Turn running under a live lease, with no message left for it. */
  async function claimWithoutMessage() {
    const { turnId } = await harness.send({ text: "How many Turns?" });
    await claimTurn(harness.engineCtx, turnId);
    // The wake arrives while the lease holds, so it claims nothing.
    await harness.runWake();
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([]);
    return turnId;
  }

  /** Sends an input and answers it, so no Turn stays open. */
  async function answerOne() {
    const { inputId } = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Still three." }),
    ]);
    return inputId;
  }

  /**
   * Copies an input into a second one that waits with no Turn, as a lost
   * wake leaves it, `minutes` old.
   */
  async function waitUnplaced(inputId: string, minutes: number) {
    const [answered] = await db()
      .select()
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.id, inputId));
    const ago = sql`now() - make_interval(mins => ${minutes})`;
    await db()
      .insert(juniorTurnInbox)
      .values({
        ...answered!,
        id: randomUUID(),
        payload: { ...answered!.payload, text: "And now?" },
        idempotencyKey: `slack-event:${randomUUID()}`,
        turnId: null,
        attemptedAt: null,
        sentAt: new Date(),
        createdAt: ago,
      });
  }

  it("places an input whose wake was lost, once it stayed unplaced", async () => {
    await waitUnplaced(await answerOne(), 1);
    await expect(sweep([])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await db()
      .update(juniorTurnInbox)
      .set({ createdAt: sql`now() - make_interval(mins => 10)` })
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    // The Turn it waited behind just ended, so that end's wake can still
    // be on its way.
    await expect(sweep([])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await ageReplies(10);
    expect(mainRequeues()).toEqual([]);
    await expect(sweep([])).resolves.toEqual({
      wakes: 1,
      ends: [],
      retries: [],
    });
    // Main's name for work that waited with no wake (heartbeat.ts:151).
    expect(mainRequeues()).toEqual([
      {
        event: "conversation.work.pending.requeued",
        turnId: undefined,
        level: "warn",
        engine: "core",
      },
    ]);
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
      { text: "Still three.", destination: harness.destination },
    ]);
  });

  it("sends nothing for an input that waits behind an open Turn", async () => {
    // The open Turn's end places the input, so no wake is lost.
    const { inputId } = await harness.send({ text: "How many Turns?" });
    await waitUnplaced(inputId, 10);

    await expect(sweep([])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });
  });

  it("sends one wake per stale window for an input that stays unplaced", async () => {
    await waitUnplaced(await answerOne(), 10);
    await ageReplies(10);

    await sweep([]);
    await sweep([]);

    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toHaveLength(1);
  });

  it("keeps one wake for an input that main's Run holds, however often the sweep finds it", async () => {
    const app = harness.withAppQueue(testApp());
    const { conversationId } = harness;
    await requestThreadWork(app, {
      conversationId,
      destination: harness.destination,
      state: app.state,
    });
    const run = await startThreadWork(app, {
      conversationId,
      state: app.state,
    });
    if (run.status !== "acquired") throw new Error("Expected main's lease");
    await harness.append({ text: "How many Turns?" });
    // Injected fault: the queue loses the input's own wake.
    harness.queue.drop(TURN_WAKE_TOPIC);
    await db()
      .update(juniorTurnInbox)
      .set({ createdAt: sql`now() - make_interval(mins => 10)` })
      .where(eq(juniorTurnInbox.conversationId, conversationId));

    const pendingWakes: number[] = [];
    for (let round = 0; round < 6; round += 1) {
      await sweep([]);
      await harness.queue.runUntilIdle(TURN_WAKE_TOPIC);
      pendingWakes.push(harness.queue.pending(TURN_WAKE_TOPIC).length);
      await harness.advanceTime(5 * 60);
      await db()
        .update(juniorTurnInbox)
        .set({
          createdAt: sql`${juniorTurnInbox.createdAt} - interval '5 minutes'`,
        })
        .where(eq(juniorTurnInbox.conversationId, conversationId));
    }
    // A held input keeps one wake, not one more for each sweep that finds it.
    expect(Math.max(...pendingWakes)).toBe(1);

    await completeThreadWork(app, {
      conversationId,
      leaseToken: run.leaseToken,
      state: app.state,
    });
    await compat__wakeCoreAfterMainRun(app, conversationId, Date.now());
    await harness.runUntilIdle();
    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
    ]);
  });

  it("runs an input whose intake wake failed, once it stayed unplaced", async () => {
    // Injected fault: the queue rejects the wake after the input commits,
    // and the source does not retry.
    vi.spyOn(harness.engineCtx.queue, "send").mockRejectedValueOnce(
      new Error("The queue is unreachable"),
    );
    await expect(harness.append({ text: "How many Turns?" })).rejects.toThrow(
      "The queue is unreachable",
    );
    await expect(sweep([])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await db()
      .update(juniorTurnInbox)
      .set({ createdAt: sql`now() - make_interval(mins => 10)` })
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    await expect(sweep([])).resolves.toEqual({
      wakes: 1,
      ends: [],
      retries: [],
    });
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
    ]);
  });

  it("runs a queued Turn whose wake was lost, once it stayed stalled", async () => {
    // Injected fault: the queue takes the wake and loses it, after the
    // placement gave the input a queued Turn.
    vi.spyOn(harness.engineCtx.queue, "send").mockResolvedValueOnce({});
    await harness.send({ text: "How many Turns?" });
    const turn = await onlyTurn();

    await expect(sweep([turn.id])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await age(turn.id, 10);
    await expect(sweep([turn.id])).resolves.toEqual({
      wakes: 1,
      ends: [],
      retries: [],
    });
    expect(mainRequeues()).toEqual([
      {
        event: "conversation.work.pending.requeued",
        turnId: turn.id,
        level: "warn",
        engine: "core",
      },
    ]);
    await harness.runUntilIdle();

    await expect(harness.turn(turn.id)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
    ]);
  });

  it("takes over a running Turn whose worker died and whose redelivery was lost", async () => {
    const turnId = await claimWithoutMessage();
    await age(turnId, 10);

    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 1,
      ends: [],
      retries: [],
    });
    // Main's name for a lease that expired (heartbeat.ts:129).
    expect(mainRequeues()).toEqual([
      {
        event: "conversation.work.lease_expired.requeued",
        turnId,
        level: "warn",
        engine: "core",
      },
    ]);
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
    ]);
  });

  it("sends nothing for a queued Turn that waits behind a running one", async () => {
    const runningId = await claimWithoutMessage();
    const { turnId: waitingId } = await createTurn(harness.engineCtx, {
      conversationId: harness.conversationId,
      priority: TURN_PRIORITY.normal,
    });
    await age(waitingId, 10);

    await expect(sweep([runningId, waitingId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });
  });

  it("sends nothing for a queued Turn that waits for its retry backoff", async () => {
    const { turnId } = await harness.send({ text: "How many Turns?" });
    await age(turnId, 10);
    // A retry backoff that ends later. Its wake waits in the queue.
    await db()
      .update(juniorTurns)
      .set({ notBefore: sql`now() + make_interval(mins => 10)` })
      .where(eq(juniorTurns.id, turnId));

    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });
  });

  it("sends a reply whose Turn-ended message was lost, once it stayed pending", async () => {
    const turnId = await replyWithoutDelivery("Three.");
    expect(harness.sends()).toEqual([]);

    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await ageReplies(10);
    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [exactDestinationKey(harness.destination)],
    });
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
    ]);
  });

  it("sends a Turn-ended message that no send recorded, once its end stayed unsent", async () => {
    const { turnId } = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();
    // As a failed send leaves the end.
    await db()
      .update(juniorTurns)
      .set({ endPublishedAt: null })
      .where(eq(juniorTurns.id, turnId));
    const nothing = { wakes: 0, ends: [], retries: [] };

    await expect(sweep([turnId])).resolves.toEqual(nothing);
    await ageReplies(10);
    await expect(sweep([turnId])).resolves.toEqual({
      ...nothing,
      ends: [turnId],
    });
    await expect(sweep([turnId])).resolves.toEqual(nothing);
  });

  it("sends a Turn-ended message again whose work never ran, so the next Turn starts", async () => {
    const turnId = await replyWithoutDelivery("Three.");
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Still three." }),
    ]);
    const next = await harness.send({ text: "And now?" });
    await harness.runUntilIdle();
    const nextTurnId = (await harness.inputTurn(next))!;
    // The next Turn waits for the first Turn's end work.
    await expect(harness.turn(nextTurnId)).resolves.toMatchObject({
      state: "queued",
    });
    const nothing = { wakes: 0, ends: [], retries: [] };

    await expect(sweep([turnId])).resolves.toEqual(nothing);
    await db()
      .update(juniorTurns)
      .set({ endPublishedAt: sql`now() - make_interval(mins => 10)` })
      .where(eq(juniorTurns.id, turnId));
    await expect(sweep([turnId])).resolves.toEqual({
      ...nothing,
      ends: [turnId],
    });
    // The resend moved the send time, so a sweep before the end work runs
    // sends nothing.
    await expect(sweep([turnId])).resolves.toEqual(nothing);
    await harness.runUntilIdle();

    await expect(harness.turn(nextTurnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
      { text: "Still three.", destination: harness.destination },
    ]);
  });

  it("sends a Turn-ended message again whose last try could not send the Turn-settled message", async () => {
    resetSlackApiMockState();
    const receiptTs = "1712345.0002";
    let endTaskRuns = 0;
    const endTasks = turnEndTasksConsumer(testApp(), harness.engineCtx);
    harness.queue.mount(
      TURN_SETTLED_TOPIC,
      {
        ...endTasks,
        handler: async (payload, metadata) => {
          await endTasks.handler(payload, metadata);
          endTaskRuns += 1;
        },
      },
      "end-tasks",
    );
    const { turnId } = await harness.send({
      text: "How many Turns?",
      slackReceiptTs: receiptTs,
    });
    await harness.queue.runUntilIdle(TURN_WAKE_TOPIC);
    // The next try of the Turn-ended work is its last, and the queue
    // refuses its Turn-settled message.
    await db()
      .update(juniorTurns)
      .set({ endHandleAttempts: 100 })
      .where(eq(juniorTurns.id, turnId));
    const send = harness.queue.send.bind(harness.queue);
    const refuseSettled = vi
      .spyOn(harness.queue, "send")
      .mockImplementation((topic, payload, options) =>
        topic === TURN_SETTLED_TOPIC
          ? Promise.reject(new Error("The queue is unreachable"))
          : send(topic, payload, options),
      );
    await harness.queue.deliverNext(TURN_ENDED_TOPIC);
    refuseSettled.mockRestore();
    // Then the queue gives up on the Turn-ended message.
    harness.queue.drop(TURN_ENDED_TOPIC);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      endHandledAt: null,
    });
    expect(harness.sends()).toHaveLength(1);

    await db()
      .update(juniorTurns)
      .set({ endPublishedAt: sql`now() - make_interval(mins => 10)` })
      .where(eq(juniorTurns.id, turnId));
    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 0,
      ends: [turnId],
      retries: [],
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      endHandledAt: expect.any(Date),
    });
    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
    ]);
    const { processingReactionEmoji, completedReactionEmoji } =
      testApp().config.slack;
    expect(
      getCapturedSlackApiCalls().flatMap((call) =>
        call.method.startsWith("reactions.")
          ? [[call.method, call.params["name"]]]
          : [],
      ),
    ).toEqual([
      ["reactions.remove", processingReactionEmoji],
      ["reactions.add", completedReactionEmoji],
    ]);
    expect(endTaskRuns).toBe(1);
  });

  it("leaves replies that wait behind a reply still retried, and sends one message per stream", async () => {
    const firstId = await replyWithoutDelivery("One.");
    await giveUpEndWork(firstId);
    const secondId = await replyWithoutDelivery("Two.");
    await ageReplies(10);
    // The first reply's send just failed and waits for its retry message.
    await db()
      .update(juniorTurnOutbox)
      .set({ updatedAt: sql`now()` })
      .where(
        and(
          eq(juniorTurnOutbox.conversationId, harness.conversationId),
          eq(juniorTurnOutbox.turnId, firstId),
        ),
      );

    await expect(sweep([firstId, secondId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await ageReplies(10);
    await expect(sweep([firstId, secondId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [exactDestinationKey(harness.destination)],
    });
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([
      { text: "One.", destination: harness.destination },
      { text: "Two.", destination: harness.destination },
    ]);
  });

  it("leaves a stream whose reply waits for its retry time, and sends another stalled stream", async () => {
    const otherThread = {
      ...harness.destination,
      threadTs: "1700000000.000200",
    };
    await giveUpEndWork(await replyWithoutDelivery("One."));
    const secondId = await replyWithoutDelivery("Two.", otherThread);
    await ageReplies(10);
    // The first stream's reply waits for a retry that is due only now.
    await db()
      .update(juniorTurnOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(
        and(
          eq(juniorTurnOutbox.conversationId, harness.conversationId),
          eq(
            juniorTurnOutbox.destinationKey,
            exactDestinationKey(harness.destination),
          ),
        ),
      );

    await expect(sweep([secondId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [exactDestinationKey(otherThread)],
    });
    await harness.runUntilIdle();
    // The retry sends the whole Conversation in order, so the first stream's
    // reply, due now, goes out first.
    expect(harness.sends()).toEqual([
      { text: "One.", destination: harness.destination },
      { text: "Two.", destination: otherThread },
    ]);
  });

  it("ends a wait past its wait_until when it was too long for a wake", async () => {
    await harness.close();
    harness = await createTurnHarness(testApp(), {
      tools: [
        waitTool("sign-in:github", {
          untilMs: () => Date.now() + 2 * 60 * 60_000,
        }),
      ],
    });
    await setModelReplies([signInCallReply()]);
    const { turnId } = await harness.send({ text: "Open my PRs." });
    await harness.runUntilIdle();
    // The queue drops a message older than its signature, so the wait sent
    // no wake.
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([]);
    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await db()
      .update(juniorTurns)
      .set({ waitUntil: sql`now() - make_interval(mins => 1)` })
      .where(eq(juniorTurns.id, turnId));
    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 0,
      ends: [turnId],
      retries: [],
    });

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "wait_expired",
      waitReasons: null,
      waitUntil: null,
    });
  });
});
