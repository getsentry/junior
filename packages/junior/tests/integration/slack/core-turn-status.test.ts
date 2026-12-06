import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  clearTurnStatus,
  showStepStatus,
} from "@/chat/providers/slack/turn-status";
import { findTurnInputs } from "@/core/turn/inbox";
import {
  claimTurn,
  createTurn,
  endTurns,
  TURN_PRIORITY,
} from "@/core/turn/state";
import { cancelTurns, findStoppableTurnIds } from "@/core/turn/cancel";
import { juniorTurns } from "@/db/schema";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../../msw/handlers/slack-api";
import { useAppContext } from "../../fixtures/app-context";
import {
  createTurnHarness,
  type TurnHarness,
} from "../../fixtures/turn-harness";

const testApp = useAppContext();
const CHANNEL_ID = "C0STATUS";
const THREAD_TS = "1700000000.000100";

const source = {
  kind: "slack" as const,
  teamId: "T123",
  channelId: CHANNEL_ID,
  visibility: "public" as const,
  messageTs: THREAD_TS,
  threadTs: THREAD_TS,
};
const inputs = [{ source }];

const statuses = () =>
  getCapturedSlackApiCalls("assistant.threads.setStatus")
    .filter((call) => call.params["thread_ts"] === THREAD_TS)
    .map((call) => call.params["status"]);

// A core step shows the status while it runs. A stop clears the status when
// it ends the Turn, so a step that wrote after it must clear it again.
describe("Slack status of a core step", () => {
  let harness: TurnHarness;

  beforeEach(async () => {
    resetSlackApiMockState();
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    await harness.close();
  });

  async function runningTurn(): Promise<string> {
    const { turnId } = await createTurn(harness.engineCtx, {
      conversationId: harness.conversationId,
      priority: TURN_PRIORITY.normal,
    });
    await claimTurn(harness.engineCtx, turnId);
    return turnId;
  }

  it("leaves the status of a running Turn when the step ends", async () => {
    const turnId = await runningTurn();
    const status = await showStepStatus(testApp(), harness.engineCtx, {
      turnId,
      inputs,
      loadingMessages: ["Thinking"],
      minVisibleMs: testApp().config.bot.statusMinVisibleMs,
    });

    await status?.release();

    expect(statuses()).toHaveLength(1);
    expect(statuses()[0]).not.toBe("");
  });

  it("clears the status again when a stop ended the Turn during the step", async () => {
    const turnId = await runningTurn();
    const status = await showStepStatus(testApp(), harness.engineCtx, {
      turnId,
      inputs,
      loadingMessages: ["Thinking"],
      minVisibleMs: testApp().config.bot.statusMinVisibleMs,
    });

    await cancelTurns(
      harness.engineCtx,
      await findStoppableTurnIds(harness.engineCtx, harness.conversationId),
      [],
    );
    await status?.release();

    expect(statuses().at(-1)).toBe("");
  });
  it("leaves the status to the next Turn in the same thread when a Turn ends", async () => {
    const first = await harness.send({ text: "check the deploy", source });
    const complete = (turnId: string) =>
      endTurns(
        harness.engineCtx,
        eq(juniorTurns.id, turnId),
        { state: "completed" },
        {},
        [],
      );
    await complete(first.turnId);
    const second = await harness.send({ text: "and the canary", source });
    const clearFirst = async () =>
      clearTurnStatus(
        testApp(),
        harness.engineCtx,
        { turnId: first.turnId, conversationId: harness.conversationId },
        await findTurnInputs(harness.engineCtx, first.turnId),
      );

    // A redelivery of the first Turn's end, while the second Turn works.
    await clearFirst();
    expect(statuses()).toEqual([]);

    await complete(second.turnId);
    await clearFirst();
    expect(statuses()).toEqual([""]);
  });
});
