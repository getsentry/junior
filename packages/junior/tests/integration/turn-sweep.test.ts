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
import { saveSlackUserNames } from "@/chat/slack/user";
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

function sweepRequeues() {
  return records
    .filter((record) => record.eventName === "turn.sweep.requeued")
    .map((record) => ({
      reason: record.attributes["app.turn.sweep.reason"],
      turnId: record.attributes["app.turn.id"],
      level: record.level,
    }));
}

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
      .where(eq(juniorTurns.threadId, harness.threadId));
    return turn!;
  }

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

  async function ageReplies(minutes: number) {
    const ago = sql`now() - make_interval(mins => ${minutes})`;
    await db()
      .update(juniorTurnOutbox)
      .set({ createdAt: ago, updatedAt: ago })
      .where(eq(juniorTurnOutbox.threadId, harness.threadId));
    await db()
      .update(juniorTurns)
      .set({ endedAt: ago })
      .where(eq(juniorTurns.threadId, harness.threadId));
  }

  const sweep = (turnIds: string[]) => sweepTurnsOf(harness, turnIds);

  async function replyWithoutDelivery(text: string, destination?: Destination) {
    await setModelReplies([createAssistantMessage({ type: "text", text })]);
    const send = harness.queue.send.bind(harness.queue);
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

  async function giveUpEndWork(turnId: string) {
    await db()
      .update(juniorTurns)
      .set({ endHandledAt: sql`now()` })
      .where(eq(juniorTurns.id, turnId));
  }

  async function claimWithoutMessage() {
    const { turnId } = await harness.send({ text: "How many Turns?" });
    await claimTurn(harness.engineCtx, turnId);
    await harness.runWake();
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([]);
    return turnId;
  }

  async function answerOne() {
    const { inputId } = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Still three." }),
    ]);
    return inputId;
  }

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
      .where(eq(juniorTurnInbox.threadId, harness.threadId));
    await expect(sweep([])).resolves.toEqual({
      wakes: 0,
      ends: [],
      retries: [],
    });

    await ageReplies(10);
    expect(sweepRequeues()).toEqual([]);
    await expect(sweep([])).resolves.toEqual({
      wakes: 1,
      ends: [],
      retries: [],
    });
    expect(sweepRequeues()).toEqual([
      {
        reason: "input_unplaced",
        turnId: undefined,
        level: "warn",
      },
    ]);
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
      { text: "Still three.", destination: harness.destination },
    ]);
  });

  it("sends nothing for an input that waits behind an open Turn", async () => {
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

  it("runs an input whose intake wake failed, once it stayed unplaced", async () => {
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
      .where(eq(juniorTurnInbox.threadId, harness.threadId));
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
    expect(sweepRequeues()).toEqual([
      {
        reason: "queued_lost",
        turnId: turn.id,
        level: "warn",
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

  it("records the inputs of a Turn whose workers all died before they read them", async () => {
    const { turnId } = await harness.send({ text: "How many Turns?" });
    await db()
      .update(juniorTurns)
      .set({ attempts: 5 })
      .where(eq(juniorTurns.id, turnId));

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "attempts_exhausted",
    });
    expect(
      (await harness.events()).flatMap(({ data }) =>
        data.type === "turn_started" || data.type === "turn_failed"
          ? [data.type]
          : data.type === "message" && data.role === "user"
            ? [data.text]
            : [],
      ),
    ).toEqual(["How many Turns?", "turn_started", "turn_failed"]);
  });

  it("takes over a running Turn whose worker died and whose redelivery was lost", async () => {
    const turnId = await claimWithoutMessage();
    await age(turnId, 10);

    await expect(sweep([turnId])).resolves.toEqual({
      wakes: 1,
      ends: [],
      retries: [],
    });
    expect(sweepRequeues()).toEqual([
      {
        reason: "lease_expired",
        turnId,
        level: "warn",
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
      threadId: harness.threadId,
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
    const endTasks = turnEndTasksConsumer(testApp(), harness.engineCtx, {
      saveSlackUserNames: (teamId, userIds) =>
        saveSlackUserNames(testApp(), teamId, userIds),
    });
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
    await db()
      .update(juniorTurnOutbox)
      .set({ updatedAt: sql`now()` })
      .where(
        and(
          eq(juniorTurnOutbox.threadId, harness.threadId),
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
    await db()
      .update(juniorTurnOutbox)
      .set({ nextAttemptAt: sql`now()` })
      .where(
        and(
          eq(juniorTurnOutbox.threadId, harness.threadId),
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
