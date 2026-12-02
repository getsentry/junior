import { describe, expect, it } from "vitest";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import { queueSlackRateLimit } from "../../msw/handlers/slack-api";
import {
  createEngineFixture,
  ENGINES,
  slackConversationId,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000300";

describe.each(ENGINES)("Delivery on %s", (engine) => {
  describe("delivery:event-turn-reply-to-location", () => {
    it("posts a timer Event's reply in the Conversation's Slack thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("I'll check the deploy in an hour.");
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();

      fixture.model.reply("The deploy finished.");
      await fixture.timerFires({
        conversationId: slackConversationId(THREAD_TS),
        intent: "Check the deploy.",
      });
      await fixture.advanceTime(EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "I'll check the deploy in an hour.",
        "The deploy finished.",
      ]);
    });
  });

  describe("delivery:slack-reply-retryable-failure-retried", () => {
    it("posts a reply after Slack rate-limits its first try", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");
      queueSlackRateLimit("chat.postMessage", 1);
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      // The rate-limited try, then the post that worked.
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "The deploy finished.",
        "The deploy finished.",
      ]);
    });
  });
});
