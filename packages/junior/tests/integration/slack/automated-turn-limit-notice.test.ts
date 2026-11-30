import { describe, expect, it } from "vitest";
import {
  pauseConversationDelivery,
  resumeConversationDelivery,
} from "@/chat/conversations/delivery-pause";
import { getConversationStoppedAtMs } from "@/chat/conversations/stop-state";
import { stopAtAutomatedTurnLimit } from "@/chat/slack/automated-turn-limit-notice";
import { getCapturedSlackApiCalls } from "../../msw/handlers/slack-api";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const conversationId = "slack:C123:1700000000.100";

describe("automated-turn limit notice", () => {
  it("stops the Conversation and posts no notice in a detached thread", async () => {
    await testApp().stores.conversations.recordActivity({
      conversationId,
      destination: {
        channelId: "C123",
        platform: "slack",
        teamId: "T123",
        threadTs: "1700000000.100",
      },
      nowMs: Date.parse("2026-08-12T17:00:00.000Z"),
      source: "slack",
      title: "Watched pull request",
      visibility: "private",
    });
    await pauseConversationDelivery(testApp(), conversationId);

    const reached = { consecutiveAutomatedTurns: 3, reached: true };
    await stopAtAutomatedTurnLimit(testApp(), {
      conversationId,
      maxTurns: 3,
      update: reached,
    });
    await expect(
      getConversationStoppedAtMs(testApp(), conversationId),
    ).resolves.toEqual(expect.any(Number));
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([]);

    await resumeConversationDelivery(testApp(), conversationId);
    await stopAtAutomatedTurnLimit(testApp(), {
      conversationId,
      maxTurns: 3,
      update: reached,
    });
    expect(
      getCapturedSlackApiCalls("chat.postMessage")[0]?.params,
    ).toMatchObject({ channel: "C123", thread_ts: "1700000000.100" });
  });
});
