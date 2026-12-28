import { describe, expect, it, onTestFinished } from "vitest";
import { publishTurnEnded } from "@/core/turn/ended";
import { modelRejected, setModelReplies } from "../fixtures/ai-emulator";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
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

async function failureNotices(harness: TurnHarness) {
  return (await harness.events())
    .map((event) => event.data)
    .filter((data) => data.type === "message" && data.noticeKind === "failure");
}

describe("a failed core Turn's notice", () => {
  it("names the model provider and links the failure's Sentry event", async () => {
    const harness = await startHarness();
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
    await expect(failureNotices(harness)).resolves.toHaveLength(1);
    expect(
      (await harness.history()).filter((item) => item.role === "assistant"),
    ).toEqual([]);
  });

  it("is written but not sent for a Turn with no Destination", async () => {
    const harness = await startHarness();
    await setModelReplies([modelRejected()]);

    await harness.send({
      text: "How many Turns?",
      source: {
        kind: "web",
        visibility: "private",
        threadId: harness.threadId,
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
      threadId: harness.threadId,
      turnId,
    });
    await harness.runUntilIdle();

    expect(harness.sends()).toHaveLength(1);
    await expect(failureNotices(harness)).resolves.toHaveLength(1);
  });
});
