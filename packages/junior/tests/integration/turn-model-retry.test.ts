import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findUnreadInputs } from "@/core/turn/inbox";
import { findDiscardedUsage } from "@/core/turn/discarded-usage";
import { createTurn, findTurn, TURN_PRIORITY } from "@/core/turn/state";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { publishWake } from "@/core/turn/wake";
import {
  modelCalls,
  modelOverloaded,
  modelRateLimited,
  modelRejected,
  replyCutOff,
  setModelReplies,
  streamDisconnected,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  MAX_ATTEMPTS,
  messageTurnId,
  storedReply,
} from "../fixtures/turn-engine";
import {
  capabilitySections,
  createTurnHarness,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { createTestAppContext, useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

let harness: TurnHarness;

function pendingWakes() {
  return harness.queue.pending(TURN_WAKE_TOPIC).length;
}

function wakeDelays() {
  return harness.queue
    .pending(TURN_WAKE_TOPIC)
    .map((message) => message.delaySeconds ?? 0);
}

function pinRetryJitter(fraction: number) {
  vi.spyOn(Math, "random").mockReturnValue(fraction);
}

describe("advanceTurn after a failed model request", () => {
  beforeEach(async () => {
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.close();
  });

  it("fails the Turn with a model error that no retry fixes, and keeps only its prompt in history", async () => {
    await setModelReplies([modelRejected()]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      endReason: "Invalid request",
      failureCode: "model_failed",
      failureReason: "invalid_request",
      stepSeq: 0,
      leaseOwner: null,
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
    ]);
    expect(pendingWakes()).toBe(0);
  });

  it("keeps the provider's message, shortened, as a failed request's end reason", async () => {
    const words = "Your prompt was flagged under our usage policy. ";
    const message = words.repeat(8).trim();
    await setModelReplies([{ error: { status: 400, message } }]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    const turn = await findTurn(harness.engineCtx, turnId);
    expect(turn).toMatchObject({
      state: "failed",
      failureCode: "model_failed",
    });
    expect(turn?.endReason).toHaveLength(240);
    expect(turn?.endReason).toBe(`${message.slice(0, 239)}…`);
  });

  it("answers a refused request on the refusal fallback model, and counts the refused reply as discarded", async () => {
    await harness.close();
    harness = await createTurnHarness(
      createTestAppContext({
        env: { AI_REFUSAL_FALLBACK_MODEL: "openai/gpt-6-astra" },
      }),
    );
    await setModelReplies([
      { reply: [{ type: "text", text: "I can't help." }], finish: "refusal" },
      createAssistantMessage({ type: "text", text: "Three Turns." }),
    ]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect((await modelCalls()).map((call) => call.model)).toEqual([
      "anthropic/claude-opus-5.5",
      "openai/gpt-6-astra",
    ]);
    const discarded = await findDiscardedUsage(harness.engineCtx, turnId);
    expect(discarded?.tokens?.outputTokens).toBeGreaterThan(0);
  });

  it("fails the Turn when the reply hits the output token limit, and writes none of its text", async () => {
    await setModelReplies([replyCutOff("Here is the first half")]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      endReason: "The reply hit the output token limit",
      failureCode: "model_failed",
      failureReason: "cut_off_output",
      stepSeq: 0,
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
    ]);
    await expect(modelCalls()).resolves.toHaveLength(1);
    const discarded = await findDiscardedUsage(harness.engineCtx, turnId);
    expect(discarded?.tokens?.outputTokens).toBeGreaterThan(0);
  });

  it.each([
    { name: "only whitespace", text: "\n\n" },
    { name: "only leaked thinking", text: "<thinking>Hmm.</thinking>" },
  ])(
    "fails the Turn when the reply has $name, and writes none of it",
    async ({ text }) => {
      await setModelReplies([
        { reply: [{ type: "text", text }], finish: "stop" },
      ]);
      const { turnId } = await harness.send({ text: "How many Turns?" });

      await harness.runWake();

      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "failed",
        endReason: "The model returned an empty response.",
        failureCode: "model_failed",
        failureReason: "empty_output",
        stepSeq: 0,
      });
      await expect(harness.history()).resolves.toEqual([
        capabilitySections(),
        turnContext(),
        personText("How many Turns?"),
      ]);
      await expect(modelCalls()).resolves.toHaveLength(1);
      expect(pendingWakes()).toBe(0);
    },
  );

  it("runs the step again after a backoff when the model stream closes mid-reply, and writes the reply once", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    await setModelReplies([
      streamDisconnected("All done, and nothing is left."),
      reply,
    ]);
    pinRetryJitter(0);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "queued",
      attempts: 1,
      stepSeq: 0,
      leaseOwner: null,
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
    ]);
    expect(wakeDelays()).toEqual([2]);
    const discarded = await findDiscardedUsage(harness.engineCtx, turnId);
    expect(discarded?.costMicroUsd).toBeGreaterThan(0);
    expect(discarded?.tokens?.inputTokens).toBeGreaterThan(0);

    await harness.advanceTime(2);
    await harness.runWake();

    await expect(
      findDiscardedUsage(harness.engineCtx, turnId),
    ).resolves.toEqual(discarded);

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(modelCalls()).resolves.toEqual([
      expect.objectContaining({ fault: "disconnect" }),
      expect.objectContaining({ fault: "none" }),
    ]);
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
    ]);
    const types = (await harness.events()).map((event) => event.data.type);
    expect(types).toEqual([
      "message",
      "turn_started",
      "structured_event",
      "system_message",
      "user_message",
      "user_message",
      "assistant_message",
    ]);
  });

  it("adds the usage of each failed reply once, also of the reply that fails the Turn", async () => {
    await setModelReplies(
      Array.from({ length: MAX_ATTEMPTS }, () =>
        streamDisconnected("All done, and nothing is left."),
      ),
    );
    pinRetryJitter(0);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();
    const first = await findDiscardedUsage(harness.engineCtx, turnId);
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await harness.advanceTime(wakeDelays()[0]!);
      await harness.runWake();
    }

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      attempts: MAX_ATTEMPTS,
    });
    await expect(
      findDiscardedUsage(harness.engineCtx, turnId),
    ).resolves.toMatchObject({
      costMicroUsd: first!.costMicroUsd * MAX_ATTEMPTS,
      tokens: { inputTokens: first!.tokens!.inputTokens! * MAX_ATTEMPTS },
    });
  });

  it("backs off longer after each overloaded try, and fails the Turn when its tries run out", async () => {
    await setModelReplies(
      Array.from({ length: MAX_ATTEMPTS }, modelOverloaded),
    );
    pinRetryJitter(0);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    const delays: number[] = [];
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      await harness.runWake();
      const [delay] = wakeDelays();
      delays.push(delay!);
      await harness.advanceTime(delay!);
    }
    await harness.runWake();

    expect(delays).toEqual([2, 4, 8]);
    await expect(modelCalls()).resolves.toHaveLength(MAX_ATTEMPTS);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "model_failed",
      failureReason: "capacity",
      attempts: MAX_ATTEMPTS,
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
    ]);
    await expect(
      findDiscardedUsage(harness.engineCtx, turnId),
    ).resolves.toEqual({ costMicroUsd: 0 });
    await expect(findUnreadInputs(harness.engineCtx, turnId)).resolves.toEqual(
      [],
    );
    expect(pendingWakes()).toBe(0);
  });

  it("ends a superseded Turn at its retryable failure, and runs the Turn ahead after its end work", async () => {
    await setModelReplies([modelOverloaded()]);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    let aheadId = "";
    const send = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (...args) => {
      ({ turnId: aheadId } = await createTurn(harness.engineCtx, {
        conversationId: harness.conversationId,
        priority: TURN_PRIORITY.supersede,
      }));
      return send(...args);
    });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    expect(wakeDelays()).toEqual([]);
    await expect(harness.turn(aheadId)).resolves.toMatchObject({
      state: "queued",
    });
    expect(
      harness.queue
        .pending(TURN_ENDED_TOPIC)
        .map((message) => [messageTurnId(message.payload), message.due]),
    ).toEqual([[turnId, true]]);
    await harness.runUntilIdle();
    await expect(harness.turn(aheadId)).resolves.toMatchObject({
      state: "completed",
    });
  });

  it("waits the Retry-After of a rate limit, up to a minute", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    await setModelReplies([modelRateLimited(30), modelRateLimited(600), reply]);
    pinRetryJitter(0);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();
    expect(wakeDelays()).toEqual([30]);
    await harness.advanceTime(30);
    await harness.runWake();
    expect(wakeDelays()).toEqual([60]);
    await harness.advanceTime(60);
    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
  });

  it("runs no step before a backoff ends, also for a wake that comes early", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    await setModelReplies([modelRateLimited(30), reply]);
    pinRetryJitter(0);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    await harness.runWake();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "queued",
      notBefore: expect.any(Date),
    });

    await publishWake(harness.engineCtx, harness.conversationId);
    await harness.runWake();

    await expect(modelCalls()).resolves.toHaveLength(1);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "queued",
      attempts: 1,
      leaseOwner: null,
    });
    expect(wakeDelays()).toEqual([30]);

    await harness.advanceTime(30);
    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
      notBefore: null,
    });
  });

  it("adds up to half of a retry's wait as jitter, also past the one-minute cap", async () => {
    await setModelReplies([modelOverloaded(), modelRateLimited(600)]);
    pinRetryJitter(0.999);
    await harness.send({ text: "How many Turns?" });

    await harness.runWake();
    expect(wakeDelays()).toEqual([3]);
    await harness.advanceTime(3);
    await harness.runWake();

    expect(wakeDelays()).toEqual([90]);
  });
});
