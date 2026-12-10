// The Slack receipt of a core Turn: Slack ingress added the processing
// reaction to a mention, and the Turn's end settles it, as main's Slack
// runtime does. Only the model and the reply's Delivery are fakes; the
// reactions go to the fake Slack API.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopConversationTree } from "@/conversations/session-stop";
import { stopTurns } from "@/core/turn/schedule";
import { DeliveryRetryableError } from "@/delivery/deliver";
import { modelRejected, setModelReplies } from "../fixtures/ai-emulator";
import { useConfig } from "../fixtures/config";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  createTurnHarness,
  hostTurnTools,
  ONE_STEP_LEASE_MS,
  type TurnHarness,
} from "../fixtures/turn-harness";
import {
  getCapturedSlackApiCalls,
  queueSlackApiError,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";
import { MOVE_EVERY_INPUT } from "../fixtures/turn-engine";

const testApp = useAppContext();

const MESSAGE_TS = "1712345.0002";

// Every reaction call to Slack, in order.
function reactionCalls() {
  return getCapturedSlackApiCalls().flatMap((call) =>
    call.method === "reactions.add" || call.method === "reactions.remove"
      ? [
          {
            method: call.method,
            channel: call.params["channel"],
            timestamp: call.params["timestamp"],
            name: call.params["name"],
          },
        ]
      : [],
  );
}

function reaction(method: "reactions.add" | "reactions.remove", name: string) {
  return { method, channel: "C123", timestamp: MESSAGE_TS, name };
}

describe("Slack receipts of core Turns", () => {
  let harness: TurnHarness;
  const emoji = () => testApp().config.slack;

  beforeEach(async () => {
    resetSlackApiMockState();
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    await harness.close();
    resetSlackApiMockState();
  });

  it("swaps the processing reaction for the completed reaction after the Turn's reply", async () => {
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);

    await harness.send({ text: "How many Turns?", slackReceiptTs: MESSAGE_TS });
    await harness.runUntilIdle();

    expect(harness.sends()).toHaveLength(1);
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
      reaction("reactions.add", emoji().completedReactionEmoji),
    ]);
  });

  it("adds the completed reaction only after a retried reply is sent", async () => {
    harness.failNextSend(new DeliveryRetryableError("Slack is unavailable"));
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);

    await harness.send({ text: "How many Turns?", slackReceiptTs: MESSAGE_TS });
    await harness.runUntilIdle();
    // The failed try.
    expect(harness.sends()).toHaveLength(1);
    expect(reactionCalls()).toEqual([]);

    await harness.advanceTime(120);
    await harness.runUntilIdle();
    expect(harness.sends()).toHaveLength(2);
    // The Turn-ended step checks back after its wait, then the receipt runs.
    await harness.advanceTime(10);
    await harness.runUntilIdle();
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
      reaction("reactions.add", emoji().completedReactionEmoji),
    ]);
  });

  // A harness on the host's tools, so the model's `addReaction` runs.
  async function hostToolsHarness(leaseMs?: number) {
    await harness.close();
    harness = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
      ...(leaseMs ? { leaseMs } : undefined),
    });
    return harness;
  }

  // The model's call of the catalog `addReaction` tool with the processing
  // emoji, which main's runtime treats as the Turn's own reaction.
  function addProcessingReaction() {
    return createAssistantMessage({
      type: "toolCall",
      name: "executeTool",
      arguments: {
        tool_name: "addReaction",
        arguments: { emoji: emoji().processingReactionEmoji },
      },
    });
  }

  // The reaction calls that settle a receipt on `timestamp`. The Turn's own
  // `reactions.add` of the processing emoji is not one.
  function settleCalls(timestamp: string) {
    return reactionCalls().filter(
      (call) =>
        call.timestamp === timestamp &&
        (call.method === "reactions.remove" ||
          call.name === emoji().completedReactionEmoji),
    );
  }

  it("leaves the processing reaction when the Turn added it as its own reaction", async () => {
    const run = await hostToolsHarness();
    await setModelReplies([
      addProcessingReaction(),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);

    const { turnId } = await run.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await run.runUntilIdle();

    await expect(run.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    // The Turn's own reaction ran.
    expect(reactionCalls()).toContainEqual(
      reaction("reactions.add", emoji().processingReactionEmoji),
    );
    expect(settleCalls(MESSAGE_TS)).toEqual([]);
  });

  it("leaves the processing reaction of a failed Turn that added it as its own reaction", async () => {
    const run = await hostToolsHarness();
    await setModelReplies([addProcessingReaction(), modelRejected()]);

    const { turnId } = await run.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await run.runUntilIdle();

    await expect(run.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    expect(settleCalls(MESSAGE_TS)).toEqual([]);
  });

  it("leaves the processing reaction when the Turn's `addReaction` ran and failed", async () => {
    const run = await hostToolsHarness();
    queueSlackApiError("reactions.add", { error: "invalid_name" });
    await setModelReplies([
      addProcessingReaction(),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);

    const { turnId } = await run.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await run.runUntilIdle();

    await expect(run.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    // The tool tried to react, as main's `keep()` needs, and Slack refused.
    expect(reactionCalls()).toEqual([
      reaction("reactions.add", emoji().processingReactionEmoji),
    ]);
  });

  it("keeps the receipt that a failed `addReaction` targeted when a newer message joins the Turn after it", async () => {
    const earlierTs = "1712345.0001";
    // One step per wake, so the newer message joins after the tool ran.
    const run = await hostToolsHarness(ONE_STEP_LEASE_MS);
    queueSlackApiError("reactions.add", { error: "invalid_name" });
    await setModelReplies([
      addProcessingReaction(),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);

    const { turnId } = await run.send({
      text: "React with eyes",
      slackReceiptTs: earlierTs,
    });
    // The model's call, then the call's run, which Slack refuses.
    await run.runWake();
    await run.runWake();
    expect(reactionCalls()).toEqual([
      {
        ...reaction("reactions.add", emoji().processingReactionEmoji),
        timestamp: earlierTs,
      },
    ]);
    const newer = await run.append({
      text: "Also check the deploy",
      slackReceiptTs: MESSAGE_TS,
    });
    await run.runUntilIdle();

    await expect(run.inputTurn(newer)).resolves.toBe(turnId);
    await expect(run.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(settleCalls(earlierTs)).toEqual([]);
    expect(settleCalls(MESSAGE_TS)).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
      reaction("reactions.add", emoji().completedReactionEmoji),
    ]);
  });

  it("removes the processing reaction when the Turn stops before its `addReaction` runs", async () => {
    // One step per wake: the model's call is stored, and its tool runs in
    // the next step.
    const run = await hostToolsHarness(ONE_STEP_LEASE_MS);
    await setModelReplies([addProcessingReaction()]);

    const { turnId } = await run.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await run.runWake();
    await stopTurns(run.engineCtx, run.conversationId, MOVE_EVERY_INPUT);
    await run.runUntilIdle();

    await expect(run.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
    ]);
  });

  it("settles the other receipts of a Turn whose `addReaction` kept one", async () => {
    const run = await hostToolsHarness();
    const earlierTs = "1712345.0001";
    await setModelReplies([
      addProcessingReaction(),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);

    await run.append({ text: "First", slackReceiptTs: earlierTs });
    const { turnId } = await run.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await run.runUntilIdle();

    await expect(run.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    // The tool reacts to the Turn's latest message, so only that receipt
    // is kept.
    expect(settleCalls(MESSAGE_TS)).toEqual([]);
    expect(settleCalls(earlierTs)).toEqual([
      {
        ...reaction("reactions.remove", emoji().processingReactionEmoji),
        timestamp: earlierTs,
      },
      {
        ...reaction("reactions.add", emoji().completedReactionEmoji),
        timestamp: earlierTs,
      },
    ]);
  });

  it("adds the completed reaction after the notice of a Turn whose model rejected the request", async () => {
    harness.failNextSend(new DeliveryRetryableError("Slack is unavailable"));
    await setModelReplies([modelRejected()]);

    const { turnId } = await harness.send({
      text: "How many Turns?",
      slackReceiptTs: MESSAGE_TS,
    });
    await harness.runUntilIdle();
    // As main, the Turn fails, and its notice's first send fails.
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "model_failed",
    });
    expect(harness.sends()).toHaveLength(1);
    expect(reactionCalls()).toEqual([]);

    await harness.advanceTime(120);
    await harness.runUntilIdle();
    expect(harness.sends()).toHaveLength(2);
    await harness.advanceTime(10);
    await harness.runUntilIdle();
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
      reaction("reactions.add", emoji().completedReactionEmoji),
    ]);
  });

  it("removes the processing reaction of a Turn that reached its limit", async () => {
    const app = useConfig(testApp(), { limits: { maxToolCallsPerTurn: 1 } });
    await harness.close();
    harness = await createTurnHarness(app, { tools: hostTurnTools(app) });
    const timeCall = (id: string) =>
      createAssistantMessage({
        type: "toolCalls",
        calls: [{ name: "systemTime", arguments: { timezone: "UTC" }, id }],
      });
    await setModelReplies([
      timeCall("call-1"),
      timeCall("call-2"),
      timeCall("call-3"),
    ]);

    const { turnId } = await harness.send({
      text: "What time is it?",
      slackReceiptTs: MESSAGE_TS,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureReason: "execution_limit",
    });
    expect(harness.sends()).toHaveLength(1);
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
    ]);
  });

  it("removes the processing reaction of a stopped Turn", async () => {
    const { turnId } = await harness.send({
      text: "How many Turns?",
      slackReceiptTs: MESSAGE_TS,
    });
    await stopTurns(
      harness.engineCtx,
      harness.conversationId,
      MOVE_EVERY_INPUT,
    );
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
    ]);
  });

  // The host's stop on the core Turn engine, with the harness's queue.
  function stopConversation(stoppedAtMs: number) {
    const app = harness.withAppQueue(
      patchConfig(testApp(), { turnEngine: "core" }),
    );
    return stopConversationTree(app, [harness.conversationId], {
      stoppedAtMs,
    });
  }

  it("removes the processing reaction of a waiting mention that a stop drops", async () => {
    await harness.append({
      text: "How many Turns?",
      slackReceiptTs: MESSAGE_TS,
    });

    await stopConversation(Date.now());

    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
    ]);
  });

  it("stops and clears the other dropped receipts when one cannot be cleared", async () => {
    await harness.append({ text: "First", slackReceiptTs: "1712345.0001" });
    await harness.append({ text: "Second", slackReceiptTs: MESSAGE_TS });
    // As main's case: the Slack setup for one receipt fails.
    const configured = patchConfig(testApp(), { turnEngine: "core" });
    let setups = 0;
    const app = harness.withAppQueue({
      ...configured,
      slackAdapter: () => {
        setups += 1;
        if (setups === 1) throw new Error("Slack adapter is unavailable");
        return configured.slackAdapter();
      },
    });

    const [stopped] = await stopConversationTree(
      app,
      [harness.conversationId],
      { stoppedAtMs: Date.now() },
    );

    expect(stopped).toMatchObject({ status: "requested" });
    expect(reactionCalls()).toHaveLength(1);
    expect(reactionCalls()[0]).toMatchObject({
      method: "reactions.remove",
      name: emoji().processingReactionEmoji,
    });
  });

  it("removes the processing reaction of a mention that placement drops while the Conversation is stopped", async () => {
    // Sent before the stop and received after it, so placement drops it.
    await stopConversation(Date.now() + 60_000);
    const sent = await harness.append({
      text: "How many Turns?",
      slackReceiptTs: MESSAGE_TS,
    });

    await harness.runUntilIdle();

    await expect(harness.inputTurn(sent)).resolves.toBeUndefined();
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
    ]);
  });

  it("leaves a message with no receipt alone", async () => {
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);

    await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();

    expect(harness.sends()).toHaveLength(1);
    expect(reactionCalls()).toEqual([]);
  });
});
