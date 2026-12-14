import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliveryRetryableError } from "@/delivery/deliver";
import { publishTurnEnded } from "@/core/turn/ended";
import type { EngineContext } from "@/core/engine-context";
import { createTurn, TURN_PRIORITY } from "@/core/turn/state";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import { watchDestination, watchDestinationKey } from "@/delivery/destination";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import {
  juniorThreadBindings,
  juniorThreads,
  juniorTurnOutbox,
  juniorTurns,
} from "@/db/schema";
import { compat__personMessageId } from "@/turn-steps/compat__message-id";
import {
  modelCalls,
  modelRejected,
  setModelReplies,
} from "../fixtures/ai-emulator";
import type { InProcessQueue } from "../fixtures/in-process-queue";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  holdDeliveryLock,
  holdStreamLock,
  waitForAdvisoryLockWait,
} from "../fixtures/delivery-locks";
import { messageTurnId, storedReply } from "../fixtures/turn-engine";
import {
  capabilitySections,
  createTurnHarness,
  instructionText,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const AFTER_EVERY_BACKOFF_SECONDS = 60;

function reply(text: string) {
  return createAssistantMessage({ type: "text", text });
}

function handledDeliveries(queue: InProcessQueue, turnId: string) {
  return queue
    .delivered(TURN_ENDED_TOPIC)
    .filter((message) => messageTurnId(message.payload) === turnId).length;
}

function readOutbox(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
) {
  return executor
    .db()
    .select()
    .from(juniorTurnOutbox)
    .where(eq(juniorTurnOutbox.conversationId, conversationId))
    .orderBy(juniorTurnOutbox.eventSeq);
}

async function allSent(
  engineCtx: Pick<EngineContext, "executor">,
  conversationId: string,
) {
  const rows = await readOutbox(engineCtx, conversationId);
  return rows.length > 0 && rows.every((row) => row.state === "sent");
}

async function compatReplyEvents(harness: TurnHarness) {
  return (await harness.events())
    .map((event) => event.data)
    .filter(
      (data) =>
        (data.type === "message" && data.role === "assistant") ||
        (data.type === "message_handled" &&
          data.messageId.includes(":assistant:")) ||
        data.type === "turn_completed" ||
        data.type === "turn_failed",
    );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Turn delivery", () => {
  let harness: TurnHarness;

  beforeEach(async () => {
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    await harness.close();
  });

  async function runAfterBackoff() {
    await harness.advanceTime(AFTER_EVERY_BACKOFF_SECONDS);
    return harness.runUntilIdle();
  }

  async function sendForReply(text: string) {
    await setModelReplies([reply(text)]);
    return harness.send({ text: "How many Turns?" });
  }

  it("checks back when another delivery holds the stream, and posts the reply once", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    const release = await holdDeliveryLock(
      engineCtx,
      conversationId,
      destination,
    );

    const { turnId } = await sendForReply("Three.");
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([]);
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({ state: "pending" }),
    ]);

    await release();
    await runAfterBackoff();
    await expect(allSent(engineCtx, conversationId)).resolves.toBe(true);
    await runAfterBackoff();
    expect(handledDeliveries(queue, turnId)).toBe(1);
    expect(queue.delivered(DELIVERY_RETRY_TOPIC)).toHaveLength(1);
    expect(harness.sends()).toEqual([{ text: "Three.", destination }]);
  });

  it("retries a reply after a retryable failure, then sends it", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    harness.failNextSend(new DeliveryRetryableError("Slack is unavailable"));

    const { turnId, inputId } = await sendForReply("Three.");
    const inputMessageId = compat__personMessageId({
      inputId,
      payload: {},
    });
    await createSqlThreadEventStore(engineCtx.executor, testApp().state).append(
      conversationId,
      [
        {
          idempotencyKey: `message:${inputMessageId}`,
          createdAtMs: Date.now(),
          data: {
            type: "message",
            messageId: inputMessageId,
            role: "user",
            text: "How many Turns?",
          },
        },
      ],
    );
    await harness.runUntilIdle();
    await expect(compatReplyEvents(harness)).resolves.toEqual([]);
    await runAfterBackoff();

    const assistantMessageId = expect.stringMatching(
      new RegExp(`^${turnId}:assistant:`),
    );
    const ended = [
      {
        type: "message",
        messageId: assistantMessageId,
        role: "assistant",
        text: "Three.",
        meta: expect.objectContaining({
          source: "slack",
          slackTs: "message-2",
        }),
      },
      { type: "message_handled", messageId: assistantMessageId },
      { type: "turn_completed", turnId, outcome: "success" },
    ];
    await expect(compatReplyEvents(harness)).resolves.toEqual(ended);
    await runAfterBackoff();
    expect(handledDeliveries(queue, turnId)).toBe(1);
    const order = (await harness.events()).flatMap(({ data }) =>
      data.type === "message_handled" && data.messageId === inputMessageId
        ? ["input handled"]
        : data.type === "turn_completed"
          ? ["ended"]
          : [],
    );
    expect(order).toEqual(["input handled", "ended"]);
    await publishTurnEnded(engineCtx, { conversationId, turnId });
    await harness.runUntilIdle();
    await expect(compatReplyEvents(harness)).resolves.toEqual(ended);
    await expect(
      engineCtx.executor
        .db()
        .select()
        .from(juniorThreadBindings)
        .where(eq(juniorThreadBindings.conversationId, conversationId)),
    ).resolves.toEqual([]);

    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({ state: "sent", attempts: 1 }),
    ]);
    expect(harness.sends()).toEqual([
      { text: "Three.", destination },
      { text: "Three.", destination },
    ]);
  });

  it("waits the Retry-After of a retryable failure before it tries a reply again", async () => {
    const { engineCtx, conversationId, queue } = harness;
    harness.failNextSend(
      new DeliveryRetryableError("Rate limited", { retryAfterMs: 2000 }),
    );

    await sendForReply("Three.");
    await harness.runUntilIdle();

    expect(queue.pending(DELIVERY_RETRY_TOPIC)).toEqual([
      expect.objectContaining({ delaySeconds: 2, due: false }),
    ]);
    await harness.advanceTime(2);
    await harness.runUntilIdle();
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({ state: "sent", attempts: 1 }),
    ]);
    expect(harness.sends()).toHaveLength(2);
  });

  it("waits at most a minute for a long Retry-After, so the sweep never takes a waiting reply", async () => {
    const { queue } = harness;
    harness.failNextSend(
      new DeliveryRetryableError("Rate limited", { retryAfterMs: 600_000 }),
    );

    await sendForReply("Three.");
    await harness.runUntilIdle();

    expect(queue.pending(DELIVERY_RETRY_TOPIC)).toEqual([
      expect.objectContaining({ delaySeconds: 60, due: false }),
    ]);
  });

  it("sends a retried reply no earlier than its retry time when a message comes during the wait", async () => {
    const { engineCtx, conversationId, queue } = harness;
    harness.failNextSend(
      new DeliveryRetryableError("Rate limited", { retryAfterMs: 30_000 }),
    );
    const { turnId } = await sendForReply("Three.");
    await harness.runUntilIdle();

    await publishTurnEnded(engineCtx, { conversationId, turnId });
    await harness.runUntilIdle();
    expect(harness.sends()).toHaveLength(1);
    expect(queue.pending(DELIVERY_RETRY_TOPIC)).toEqual([
      expect.objectContaining({ delaySeconds: 30, due: false }),
    ]);

    await harness.advanceTime(30);
    await harness.runUntilIdle();
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({
        state: "sent",
        attempts: 1,
        nextAttemptAt: null,
      }),
    ]);
    expect(harness.sends()).toHaveLength(2);
  });

  it("records no outbox row for an input whose answer is only the history, and writes its reply message at the Turn end", async () => {
    const { engineCtx, conversationId, queue } = harness;
    await setModelReplies([reply("Three.")]);

    const { turnId } = await harness.send({
      text: "How many Turns?",
      source: { kind: "web", visibility: "private", conversationId },
      destination: null,
    });
    await harness.runUntilIdle();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(handledDeliveries(queue, turnId)).toBe(1);

    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([]);
    expect(harness.sends()).toEqual([]);
    await expect(compatReplyEvents(harness)).resolves.toEqual([
      expect.objectContaining({ role: "assistant", text: "Three." }),
      expect.objectContaining({ type: "message_handled" }),
      { type: "turn_completed", turnId, outcome: "success" },
    ]);
  });

  it("writes main's failed Turn end for a Turn that fails", async () => {
    await setModelReplies([modelRejected()]);

    const { turnId } = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    expect(turn.state).toBe("failed");
    await expect(compatReplyEvents(harness)).resolves.toEqual([
      expect.objectContaining({
        type: "message",
        messageId: `${turnId}:assistant:failure`,
      }),
      { type: "message_handled", messageId: `${turnId}:assistant:failure` },
      {
        type: "turn_failed",
        turnId,
        failureCode: "model_execution_failed",
        failureReason: "invalid_request",
        eventId: turn.failureEventId,
      },
    ]);
  });

  it("sends to the input's Destination, not the Conversation's Location", async () => {
    const { conversationId, location } = harness;
    const threadTs = "1718123999.000000";
    await setModelReplies([reply("Three.")]);

    await harness.send({
      text: "How many Turns?",
      destination: {
        platform: "slack",
        teamId: location.teamId,
        channelId: location.channelId,
        threadTs,
      },
    });
    await harness.runUntilIdle();

    expect(harness.sends().map((send) => send.destination)).toEqual([
      expect.objectContaining({ threadTs }),
    ]);
    await expect(
      readOutbox(harness.engineCtx, conversationId),
    ).resolves.toEqual([
      expect.objectContaining({
        state: "sent",
        destination: expect.objectContaining({ threadTs }),
      }),
    ]);
  });

  it("keeps one row per reply and Destination for inserts of this release and the one before", async () => {
    const { conversationId } = harness;
    await sendForReply("Three.");
    await harness.runUntilIdle();
    const [row] = await readOutbox(harness.engineCtx, conversationId);
    const db = harness.engineCtx.executor.db();
    const copy = {
      conversationId,
      turnId: row!.turnId,
      eventSeq: row!.eventSeq,
      destination: row!.destination,
      destinationKey: row!.destinationKey,
      state: "pending" as const,
    };

    await db
      .insert(juniorTurnOutbox)
      .values({ ...copy, id: randomUUID() })
      .onConflictDoNothing();
    await db
      .insert(juniorTurnOutbox)
      .values({ ...copy, id: randomUUID() })
      .onConflictDoNothing({
        target: [
          juniorTurnOutbox.conversationId,
          juniorTurnOutbox.eventSeq,
          juniorTurnOutbox.destinationKey,
        ],
      });

    await expect(
      readOutbox(harness.engineCtx, conversationId),
    ).resolves.toEqual([
      expect.objectContaining({ id: row!.id, state: "sent" }),
    ]);
  });

  it("claims the thread that a reply with no thread starts", async () => {
    const { engineCtx, conversationId, location } = harness;
    await setModelReplies([reply("Three.")]);

    await harness.send({
      text: "How many Turns?",
      destination: {
        platform: "slack",
        teamId: location.teamId,
        channelId: location.channelId,
      },
    });
    await harness.runUntilIdle();

    await expect(
      engineCtx.executor
        .db()
        .select()
        .from(juniorThreadBindings)
        .where(eq(juniorThreadBindings.conversationId, conversationId)),
    ).resolves.toEqual([
      expect.objectContaining({
        provider: "slack",
        providerDestinationId: location.channelId,
        providerConversationId: "message-1",
      }),
    ]);
  });

  it("keeps a Destination it does not know, as the Source wrote it", async () => {
    const { engineCtx, conversationId } = harness;
    const destination = { platform: "carrier-pigeon", coop: 3 };
    await setModelReplies([reply("Three.")]);

    const { turnId } = await harness.send({
      text: "How many Turns?",
      destination,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({ destination }),
    ]);
  });

  it("fails a reply whose Destination is not valid, without sending it", async () => {
    const { engineCtx, conversationId, location } = harness;
    await setModelReplies([reply("Three.")]);

    const { turnId } = await harness.send({
      text: "How many Turns?",
      destination: { platform: "slack", teamId: location.teamId },
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({
        state: "failed",
        attempts: 0,
        error: "The Destination is not valid",
      }),
    ]);
    expect(harness.sends()).toEqual([]);
  });

  it("fails a reply whose send throws an error that is not retryable", async () => {
    const { engineCtx, conversationId } = harness;
    harness.failNextSend(new Error("channel_not_found"));

    await sendForReply("Three.");
    await harness.runUntilIdle();
    await runAfterBackoff();

    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({
        state: "failed",
        attempts: 1,
        error: "channel_not_found",
      }),
      expect.objectContaining({ state: "sent" }),
    ]);
    expect(harness.sends()).toEqual([
      expect.objectContaining({ text: "Three." }),
      expect.objectContaining({
        text: expect.stringContaining("I ran into an internal error"),
      }),
    ]);
    await expect(compatReplyEvents(harness)).resolves.toEqual([
      expect.objectContaining({
        type: "turn_failed",
        failureCode: "delivery_failed",
      }),
    ]);
  });

  it("posts the reply on a redelivered wake after a crash before the Turn-ended message", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    const { turnId } = await sendForReply("Three.");
    vi.spyOn(queue, "send").mockRejectedValueOnce(
      new Error("The queue is unreachable"),
    );

    await harness.runWake();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(queue.pending(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({ deliveryCount: 1 }),
    ]);

    await harness.runUntilIdle();
    await expect(allSent(engineCtx, conversationId)).resolves.toBe(true);

    expect(harness.sends()).toEqual([{ text: "Three.", destination }]);
  });

  it("keeps a reply's outbox row when the queue drops its Turn-ended message, and the next one sends it", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    const { turnId } = await sendForReply("Three.");
    const send = queue.send.bind(queue);
    vi.spyOn(queue, "send").mockImplementation((topic, payload, options) =>
      topic === TURN_ENDED_TOPIC
        ? Promise.resolve({})
        : send(topic, payload, options),
    );

    await harness.runUntilIdle();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([]);
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({ turnId, state: "pending" }),
    ]);

    vi.mocked(queue.send).mockRestore();
    await publishTurnEnded(engineCtx, { conversationId, turnId });
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([{ text: "Three.", destination }]);
  });
  function duringNextModelRequest(during: () => Promise<unknown>) {
    const send = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (...args) => {
      await during();
      return send(...args);
    });
  }

  it("posts the reply that missed an input during its request, then the reply that answers that input", async () => {
    const { destination } = harness;
    const first = reply("Three.");
    const answer = reply("None failed.");
    await setModelReplies([first, answer]);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    duringNextModelRequest(() =>
      harness.send({ text: "And how many failed?" }),
    );

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      { text: "Three.", destination },
      { text: "None failed.", destination },
    ]);
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(first),
      personText("And how many failed?"),
      storedReply(answer),
    ]);
    const [, next] = await modelCalls();
    const texts = next!.messages.flatMap((message) =>
      message.parts.map((part) => part.text),
    );
    expect(texts.slice(texts.indexOf("Three."))).toEqual([
      "Three.",
      instructionText("And how many failed?"),
    ]);
  });

  it("records a failed Turn's notice in its end commit, so a reply's retry sends it before main's end", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    harness.failNextSend(new DeliveryRetryableError("Slack is unavailable"));
    await setModelReplies([reply("Three."), modelRejected()]);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    duringNextModelRequest(() =>
      harness.send({ text: "And how many failed?" }),
    );
    await queue.runUntilIdle(TURN_WAKE_TOPIC);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({ turnId, state: "pending", attempts: 1 }),
      expect.objectContaining({ turnId, state: "pending", attempts: 0 }),
    ]);

    await harness.advanceTime(AFTER_EVERY_BACKOFF_SECONDS);
    await queue.runUntilIdle(DELIVERY_RETRY_TOPIC);

    expect(harness.sends()).toEqual([
      { text: "Three.", destination },
      { text: "Three.", destination },
      {
        text: expect.stringContaining("Reference:"),
        destination,
      },
    ]);
    const ends = (await compatReplyEvents(harness)).flatMap((data) =>
      data.type === "message_handled" || data.type === "turn_failed"
        ? [data.type === "turn_failed" ? "ended" : data.messageId]
        : [],
    );
    expect(ends.slice(-2)).toEqual([`${turnId}:assistant:failure`, "ended"]);
    expect(queue.pending(TURN_SETTLED_TOPIC)).toEqual([]);
    await harness.runUntilIdle();
    expect(harness.sends()).toHaveLength(3);
  });

  it("keeps the wake of a step whose mid-Turn send throws, and sends the reply from the retry message", async () => {
    const { destination, queue } = harness;
    await setModelReplies([reply("Three."), reply("None failed.")]);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    duringNextModelRequest(() =>
      harness.send({ text: "And how many failed?" }),
    );
    harness.failNextSend(new DeliveryRetryableError("Slack is unavailable"));
    const send = queue.send.bind(queue);
    let queueDown = true;
    vi.spyOn(queue, "send").mockImplementation((topic, payload, options) => {
      if (topic === DELIVERY_RETRY_TOPIC && queueDown) {
        queueDown = false;
        return Promise.reject(new Error("The queue is down"));
      }
      return send(topic, payload, options);
    });

    await harness.runWake();

    expect(queue.delivered(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({ deliveryCount: 1 }),
    ]);
    expect(queue.pending(DELIVERY_RETRY_TOPIC)).toHaveLength(1);
    await runAfterBackoff();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      { text: "Three.", destination },
      { text: "Three.", destination },
      { text: "None failed.", destination },
    ]);
  });

  it("posts the final reply of a Turn that another Turn supersedes while it waits on a newer input", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    await setModelReplies([reply("Three.")]);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    duringNextModelRequest(async () => {
      await harness.send({ text: "And how many failed?" });
      await createTurn(engineCtx, {
        conversationId,
        priority: TURN_PRIORITY.supersede,
      });
    });

    await harness.runWake();
    await queue.runUntilIdle(TURN_ENDED_TOPIC);

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    expect(harness.sends()).toEqual([{ text: "Three.", destination }]);
  });

  it("starts the next Turn after the last try of the previous Turn's end work, and never sends that Turn's reply", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    const release = await holdDeliveryLock(
      engineCtx,
      conversationId,
      destination,
    );
    const { turnId } = await sendForReply("Three.");
    await harness.runUntilIdle();
    await setModelReplies([reply("None.")]);
    const next = await harness.send({ text: "And how many failed?" });
    await harness.runUntilIdle();
    const nextTurnId = (await harness.inputTurn(next))!;
    await expect(harness.turn(nextTurnId)).resolves.toMatchObject({
      state: "queued",
    });

    for (let tries = 1; tries < 26; tries += 1) {
      await harness.advanceTime(10);
      await queue.runUntilIdle(TURN_ENDED_TOPIC);
    }
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      endHandleAttempts: 26,
      endHandledAt: null,
    });
    await harness.advanceTime(10);
    const lastTry = queue.runUntilIdle(TURN_ENDED_TOPIC);
    await waitForAdvisoryLockWait(engineCtx);
    await release();
    await lastTry;

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      endHandleAttempts: 27,
      endHandledAt: expect.any(Date),
    });
    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({
        turnId,
        state: "failed",
        error: "The Turn's end work gave up",
      }),
    ]);
    await expect(compatReplyEvents(harness)).resolves.toEqual([
      expect.objectContaining({
        type: "turn_failed",
        turnId,
        failureCode: "delivery_failed",
      }),
    ]);
    await runAfterBackoff();
    await expect(harness.turn(nextTurnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([{ text: "None.", destination }]);
    const prompt = JSON.stringify((await modelCalls()).at(-1)?.messages);
    expect(prompt).toContain("And how many failed?");
    expect(prompt).not.toContain("Three.");
  });

  it("posts the automated-turn limit notice on its end work's last try while the reply stays pending", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    const release = await holdDeliveryLock(
      engineCtx,
      conversationId,
      destination,
    );
    const { turnId } = await sendForReply("Three.");
    await harness.runUntilIdle();
    const db = engineCtx.executor.db();
    const turnEnd = db
      .select({ endedAt: juniorTurns.endedAt })
      .from(juniorTurns)
      .where(eq(juniorTurns.id, turnId));
    await db
      .update(juniorThreads)
      .set({ automatedTurnLimitAt: sql`(${turnEnd})` })
      .where(eq(juniorThreads.conversationId, conversationId));
    while ((await harness.turn(turnId))?.endHandleAttempts !== 26) {
      await harness.advanceTime(10);
      await queue.runUntilIdle(TURN_ENDED_TOPIC);
    }
    await harness.advanceTime(10);
    const lastTry = queue.runUntilIdle(TURN_ENDED_TOPIC);
    await waitForAdvisoryLockWait(engineCtx);
    await release();
    await lastTry;

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      endHandledAt: expect.any(Date),
    });
    const notices = (await harness.events()).filter(
      ({ data }) =>
        data.type === "structured_event" &&
        data.name === "automated_turn_limit",
    );
    expect(notices).toHaveLength(1);
  });

  it("ends a Turn completed on its end work's last try when only an agent update waits", async () => {
    const { engineCtx, conversationId, destination, queue } = harness;
    const watch = watchDestination("watch-1");
    const watchKey = watchDestinationKey("watch-1");
    const releaseReply = await holdDeliveryLock(
      engineCtx,
      conversationId,
      destination,
    );
    const release = await holdStreamLock(engineCtx, conversationId, watchKey);
    const { turnId } = await sendForReply("Three.");
    await harness.runUntilIdle();
    const [replyRow] = await readOutbox(engineCtx, conversationId);
    await engineCtx.executor.db().insert(juniorTurnOutbox).values({
      id: randomUUID(),
      conversationId,
      turnId,
      eventSeq: replyRow!.eventSeq,
      destination: watch,
      destinationKey: watchKey,
      state: "pending",
    });
    await releaseReply();
    await runAfterBackoff();
    expect(harness.sends()).toEqual([{ text: "Three.", destination }]);
    while ((await harness.turn(turnId))?.endHandleAttempts !== 26) {
      await harness.advanceTime(10);
      await queue.runUntilIdle(TURN_ENDED_TOPIC);
    }
    await harness.advanceTime(10);
    const lastTry = queue.runUntilIdle(TURN_ENDED_TOPIC);
    await waitForAdvisoryLockWait(engineCtx);
    await release();
    await lastTry;

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      endHandledAt: expect.any(Date),
    });
    expect(harness.sends()).toEqual([{ text: "Three.", destination }]);
    await expect(compatReplyEvents(harness)).resolves.toContainEqual(
      expect.objectContaining({ type: "turn_completed", turnId }),
    );
  });

  it("fails a reply after its fifth retryable failure, then posts the next Turn's reply", async () => {
    const { engineCtx, conversationId, destination } = harness;
    const release = await holdDeliveryLock(
      engineCtx,
      conversationId,
      destination,
    );
    await sendForReply("Three.");
    await harness.runUntilIdle();
    await sendForReply("None.");
    await harness.runUntilIdle();
    const [head] = await readOutbox(engineCtx, conversationId);
    await engineCtx.executor
      .db()
      .update(juniorTurnOutbox)
      .set({ attempts: 4 })
      .where(eq(juniorTurnOutbox.id, head!.id));
    harness.failNextSend(new DeliveryRetryableError("Slack is unavailable"));

    await release();
    await runAfterBackoff();

    await expect(readOutbox(engineCtx, conversationId)).resolves.toEqual([
      expect.objectContaining({
        state: "failed",
        attempts: 5,
        error: expect.any(String),
        sentAt: null,
      }),
      expect.objectContaining({ state: "sent", attempts: 0 }),
      expect.objectContaining({ state: "sent", attempts: 0 }),
    ]);
    expect(harness.sends()).toEqual([
      { text: "Three.", destination },
      {
        text: expect.stringContaining("I ran into an internal error"),
        destination,
      },
      { text: "None.", destination },
    ]);
  });
});
