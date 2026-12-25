import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopThreadTree } from "@/threads/actions/session-stop";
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
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { MOVE_EVERY_INPUT } from "../fixtures/turn-engine";

const testApp = useAppContext();

const MESSAGE_TS = "1712345.0002";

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

  it("adds the completed reaction only after a retried reply is sent", async () => {
    harness.failNextSend(new DeliveryRetryableError("Slack is unavailable"));
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);

    await harness.send({ text: "How many Turns?", slackReceiptTs: MESSAGE_TS });
    await harness.runUntilIdle();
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

  async function hostToolsHarness(leaseMs?: number) {
    await harness.close();
    harness = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
      ...(leaseMs ? { leaseMs } : undefined),
    });
    return harness;
  }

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

  it("removes the processing reaction when the Turn stops before its `addReaction` runs", async () => {
    const run = await hostToolsHarness(ONE_STEP_LEASE_MS);
    await setModelReplies([addProcessingReaction()]);

    const { turnId } = await run.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await run.runWake();
    await stopTurns(run.engineCtx, run.threadId, MOVE_EVERY_INPUT);
    await run.runUntilIdle();

    await expect(run.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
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

  function stopThread(stoppedAtMs: number) {
    const app = harness.withAppQueue(testApp());
    return stopThreadTree(app, [harness.threadId], {
      stoppedAtMs,
    });
  }

  it("removes the processing reaction of a waiting mention that a stop drops", async () => {
    await harness.append({
      text: "How many Turns?",
      slackReceiptTs: MESSAGE_TS,
    });

    await stopThread(Date.now());

    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
    ]);
  });

  it("stops and clears the other dropped receipts when one cannot be cleared", async () => {
    await harness.append({ text: "First", slackReceiptTs: "1712345.0001" });
    await harness.append({ text: "Second", slackReceiptTs: MESSAGE_TS });
    const configured = testApp();
    let setups = 0;
    const app = harness.withAppQueue({
      ...configured,
      slackAdapter: () => {
        setups += 1;
        if (setups === 1) throw new Error("Slack adapter is unavailable");
        return configured.slackAdapter();
      },
    });

    const [stopped] = await stopThreadTree(app, [harness.threadId], {
      stoppedAtMs: Date.now(),
    });

    expect(stopped).toMatchObject({ status: "requested" });
    expect(reactionCalls()).toHaveLength(1);
    expect(reactionCalls()[0]).toMatchObject({
      method: "reactions.remove",
      name: emoji().processingReactionEmoji,
    });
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
