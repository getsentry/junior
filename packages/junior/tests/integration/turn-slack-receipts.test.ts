// The Slack receipt of a core Turn: Slack ingress added the processing
// reaction to a mention, and the Turn's end settles it, as main's Slack
// runtime does. Only the model and the reply's Delivery are fakes; the
// reactions go to the fake Slack API.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopTurns } from "@/core/turn/schedule";
import { DeliveryRetryableError } from "@/delivery/deliver";
import { modelRejected, setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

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
    // The receipt checks back after its own wait.
    await harness.advanceTime(10);
    await harness.runUntilIdle();
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
      reaction("reactions.add", emoji().completedReactionEmoji),
    ]);
  });

  it("leaves the processing reaction when the Turn added it as its own reaction", async () => {
    await setModelReplies([
      createAssistantMessage({
        type: "toolCall",
        name: "addReaction",
        arguments: { emoji: emoji().processingReactionEmoji },
      }),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);

    const { turnId } = await harness.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(
      reactionCalls().filter(
        (call) =>
          call.method === "reactions.remove" ||
          call.name === emoji().completedReactionEmoji,
      ),
    ).toEqual([]);
  });

  it("leaves the processing reaction of a failed Turn that added it as its own reaction", async () => {
    await setModelReplies([
      createAssistantMessage({
        type: "toolCall",
        name: "addReaction",
        arguments: { emoji: emoji().processingReactionEmoji },
      }),
      modelRejected(),
    ]);

    const { turnId } = await harness.send({
      text: "React with eyes",
      slackReceiptTs: MESSAGE_TS,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    expect(
      reactionCalls().filter((call) => call.method === "reactions.remove"),
    ).toEqual([]);
  });

  it("removes the processing reaction of a failed Turn", async () => {
    await setModelReplies([modelRejected()]);

    const { turnId } = await harness.send({
      text: "How many Turns?",
      slackReceiptTs: MESSAGE_TS,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    expect(reactionCalls()).toEqual([
      reaction("reactions.remove", emoji().processingReactionEmoji),
    ]);
  });

  it("removes the processing reaction of a stopped Turn", async () => {
    const { turnId } = await harness.send({
      text: "How many Turns?",
      slackReceiptTs: MESSAGE_TS,
    });
    await stopTurns(harness.engineCtx, harness.conversationId);
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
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
