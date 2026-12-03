// The failure notice of a failed core Turn: main's text and Reference, sent
// to the Turn's Destination. Only the model and the Delivery are fakes.
import { describe, expect, it, onTestFinished } from "vitest";
import { publishTurnEnded } from "@/core/turn/ended";
import { modelRejected, setModelReplies } from "../fixtures/ai-emulator";
import { useConfig } from "../fixtures/config";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";
import type { AppContext } from "@/app/context";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

async function startHarness(
  options: Parameters<typeof createTurnHarness>[1] = {},
  app: AppContext = testApp(),
): Promise<TurnHarness> {
  const harness = await createTurnHarness(app, options);
  onTestFinished(() => harness.close());
  return harness;
}

/** A model reply that calls systemTime once, with `id`. */
function timeCall(id: string) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "systemTime", arguments: { timezone: "UTC" }, id }],
  });
}

async function failureNotices(harness: TurnHarness) {
  return (await harness.events())
    .map((event) => event.data)
    .filter(
      (data) =>
        data.type === "message" &&
        data.messageId.endsWith(":assistant:failure"),
    );
}

describe("a failed core Turn's notice", () => {
  it("names the model provider and links the failure's Sentry event", async () => {
    const harness = await startHarness();
    // Injected fault: the model provider rejects the request.
    await setModelReplies([modelRejected()]);

    const { turnId } = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    expect(turn.state).toBe("failed");
    expect(harness.sends()).toEqual([
      {
        text: expect.stringMatching(
          new RegExp(
            `rejected this request as invalid\\. .* Reference: .*event_id=${turn.failureEventId}`,
          ),
        ),
        destination: expect.objectContaining({ platform: "slack" }),
      },
    ]);
    // As main, the notice is a visible message only, not agent history.
    await expect(failureNotices(harness)).resolves.toHaveLength(1);
    expect(
      (await harness.history()).filter((item) => item.role === "assistant"),
    ).toEqual([]);
  });

  it("has main's text for a Turn that reached its limit", async () => {
    const app = useConfig(testApp(), { limits: { maxToolCallsPerTurn: 1 } });
    const harness = await startHarness({ tools: hostTurnTools(app) }, app);
    await setModelReplies([
      timeCall("call-1"),
      timeCall("call-2"),
      timeCall("call-3"),
    ]);

    const { turnId } = await harness.send({ text: "What time is it?" });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "step_failed",
      failureReason: "execution_limit",
    });
    expect(harness.sends().map((send) => send.text)).toEqual([
      expect.stringMatching(
        /^I couldn't finish this request because this turn reached its execution limit\. .*Reference: /,
      ),
    ]);
  });

  it("has main's internal-error text for a Turn whose step throws on each try", async () => {
    // Injected fault: building the step's tools fails each time.
    const harness = await startHarness({
      tools: () => Promise.reject(new Error("The tool registry is down")),
    });

    const { turnId } = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "attempts_exhausted",
      failureReason: null,
    });
    expect(harness.sends().map((send) => send.text)).toEqual([
      expect.stringMatching(
        /^I ran into an internal error while processing that\. Reference: /,
      ),
    ]);
  });

  it("is written but not sent for a Turn with no Destination", async () => {
    const harness = await startHarness();
    await setModelReplies([modelRejected()]);

    await harness.send({
      text: "How many Turns?",
      source: {
        kind: "web",
        visibility: "private",
        conversationId: harness.conversationId,
      },
      destination: null,
    });
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([]);
    await expect(failureNotices(harness)).resolves.toHaveLength(1);
  });

  it("is sent once when the Turn-ended message comes again", async () => {
    const harness = await startHarness();
    await setModelReplies([modelRejected()]);

    const { turnId } = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();
    await publishTurnEnded(harness.engineCtx, {
      conversationId: harness.conversationId,
      turnId,
    });
    await harness.runUntilIdle();

    expect(harness.sends()).toHaveLength(1);
    await expect(failureNotices(harness)).resolves.toHaveLength(1);
  });
});
