import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findUnreadInputs } from "@/core/turn/inbox";
import {
  createTurn,
  findDiscardedUsage,
  TURN_PRIORITY,
} from "@/core/turn/state";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { publishWake } from "@/core/turn/wake";
import {
  modelCalls,
  type ModelRule,
  modelOverloaded,
  modelRateLimited,
  modelRejected,
  replyCutOff,
  replyRule,
  setModelReplies,
  setModelRules,
  streamDisconnected,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  MAX_ATTEMPTS,
  messageTurnId,
  sendTool,
  storedReply,
} from "../fixtures/turn-engine";
import {
  capabilitySections,
  createTurnHarness,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

let harness: TurnHarness;

/** The wakes that wait for a delivery. */
function pendingWakes() {
  return harness.queue.pending(TURN_WAKE_TOPIC).length;
}

/** The delays, in seconds, of the wakes that wait for a delivery. */
function wakeDelays() {
  return harness.queue
    .pending(TURN_WAKE_TOPIC)
    .map((message) => message.delaySeconds ?? 0);
}

/**
 * Pins the jitter of model retries to `fraction` of its range, so a test
 * knows each wait. 0 gives the wait without jitter.
 */
function pinRetryJitter(fraction: number) {
  vi.spyOn(Math, "random").mockReturnValue(fraction);
}

// A failed model request on the real path: an input goes through
// appendInput, the host's wake consumer runs the steps from the queue, and
// the AI emulator injects the failure. A failure that can work later queues
// the Turn again with `not_before` and a wake after a backoff; any other one
// fails it.
describe("advanceTurn after a failed model request", () => {
  beforeEach(async () => {
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.close();
  });

  it("fails the Turn with a model error that no retry fixes, and writes no history", async () => {
    // Injected fault: the model provider rejects the request.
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
    await expect(harness.history()).resolves.toEqual([]);
    expect(pendingWakes()).toBe(0);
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
    await expect(harness.history()).resolves.toEqual([]);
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
      await expect(harness.history()).resolves.toEqual([]);
      await expect(modelCalls()).resolves.toHaveLength(1);
      expect(pendingWakes()).toBe(0);
    },
  );

  it("runs the step again after a backoff when the model stream closes mid-reply, and writes the reply once", async () => {
    // Injected fault: the stream closes after the first chunk.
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
    await expect(harness.history()).resolves.toEqual([]);
    expect(wakeDelays()).toEqual([2]);
    // The provider billed the input of the dropped reply.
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
    // Compat: the second claim of step 0 writes main's rows again,
    // and their idempotency keys keep one of each.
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
    // Each try sends the same request, so each costs the same.
    await expect(
      findDiscardedUsage(harness.engineCtx, turnId),
    ).resolves.toMatchObject({
      costMicroUsd: first!.costMicroUsd * MAX_ATTEMPTS,
      tokens: { inputTokens: first!.tokens!.inputTokens! * MAX_ATTEMPTS },
    });
  });

  it("backs off longer after each overloaded try, and fails the Turn when its tries run out", async () => {
    // Injected fault: the model provider stays overloaded.
    await setModelReplies(
      Array.from({ length: MAX_ATTEMPTS }, modelOverloaded),
    );
    pinRetryJitter(0);
    const { turnId, inputId } = await harness.send({
      text: "How many Turns?",
    });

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
    await expect(harness.history()).resolves.toEqual([]);
    // An error response bills nothing.
    await expect(
      findDiscardedUsage(harness.engineCtx, turnId),
    ).resolves.toEqual({ costMicroUsd: 0 });
    await expect(findUnreadInputs(harness.engineCtx, turnId)).resolves.toEqual([
      expect.objectContaining({ inputId }),
    ]);
    expect(pendingWakes()).toBe(0);
  });

  it("ends a superseded Turn at its retryable failure, and runs the Turn ahead in the same wake", async () => {
    // Injected fault: the model provider is overloaded.
    await setModelReplies([modelOverloaded()]);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    let aheadId = "";
    const send = globalThis.fetch;
    // A Turn that supersedes this one arrives while its model request runs.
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
    // No retry, and the loop claims the Turn ahead with no wake of its own.
    // That Turn has no input, so it fails.
    expect(wakeDelays()).toEqual([]);
    await expect(harness.turn(aheadId)).resolves.toMatchObject({
      state: "failed",
      attempts: 1,
    });
    expect(
      harness.queue
        .pending(TURN_ENDED_TOPIC)
        .map((message) => [messageTurnId(message.payload), message.due]),
    ).toEqual([
      [turnId, true],
      [aheadId, true],
    ]);
  });

  it("waits the Retry-After of a rate limit, up to a minute", async () => {
    // Injected fault: the model provider rate limits two requests.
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
    // Injected fault: the model provider rate limits one request.
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    await setModelReplies([modelRateLimited(30), reply]);
    pinRetryJitter(0);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    await harness.runWake();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "queued",
      notBefore: expect.any(Date),
    });

    // A wake before the backoff ends, as a new input or the sweep sends.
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
    // Injected fault: the model provider is overloaded, then rate limits.
    await setModelReplies([modelOverloaded(), modelRateLimited(600)]);
    pinRetryJitter(0.999);
    await harness.send({ text: "How many Turns?" });

    await harness.runWake();
    expect(wakeDelays()).toEqual([3]);
    await harness.advanceTime(3);
    await harness.runWake();

    expect(wakeDelays()).toEqual([90]);
  });

  it("leaves the input unread when the model step fails", async () => {
    // Injected fault: the model provider rejects the request.
    await setModelReplies([modelRejected()]);
    const { turnId, inputId } = await harness.send({
      text: "How many Turns?",
    });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    await expect(harness.history()).resolves.toEqual([]);
    await expect(findUnreadInputs(harness.engineCtx, turnId)).resolves.toEqual([
      expect.objectContaining({ inputId }),
    ]);
  });
});

// An upstream without the inline-tools beta rejects a request that sends
// tool changes after the history. Only a request with native tool changes
// declares Pi's deferred placeholder tool, so the emulator rejects exactly
// those requests.
const TOOL_CHANGE_REJECTED =
  "tools.0: Input tag 'tool_addition' found using 'type' does not match any of the expected tags";
function toolChangesRejected(match?: ModelRule["match"]): ModelRule {
  return { match, error: { status: 400, message: TOOL_CHANGE_REJECTED } };
}

describe("advanceTurn when a provider rejects native tool changes", () => {
  beforeEach(async () => {
    harness = await createTurnHarness(testApp(), {
      tools: [sendTool([])],
      nativeToolChanges: true,
    });
  });

  afterEach(async () => {
    await harness.close();
  });

  it("sends the request again once without them, and completes", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    await setModelRules([
      toolChangesRejected({ tool: "__pi_deferred_placeholder__" }),
      { ...replyRule(reply), times: 1 },
    ]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(modelCalls()).resolves.toEqual([
      expect.objectContaining({ status: 400 }),
      expect.objectContaining({ status: 200 }),
    ]);
  });

  it("fails the Turn when the request without them is rejected too", async () => {
    await setModelRules([toolChangesRejected()]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureReason: "invalid_request",
    });
    await expect(modelCalls()).resolves.toHaveLength(2);
  });

  it("does not retry another invalid request", async () => {
    await setModelReplies([modelRejected()]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    await expect(modelCalls()).resolves.toHaveLength(1);
  });
});
