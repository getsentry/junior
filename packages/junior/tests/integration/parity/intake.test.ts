import { describe, expect, it } from "vitest";
import {
  createEngineFixture,
  ENGINES,
  slackConversationId,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";

describe.each(ENGINES)("Intake on %s", { timeout: 30_000 }, (engine) => {
  describe("intake:slack-redelivery-dedupe", () => {
    // The input id is not visible, so the test shows what it keys on: one
    // Slack message ts is one input, whatever event type or retry brings it.
    it("takes a Slack message that arrives three times as one input", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy looks fine.");

      // Slack sends the mention as `app_mention` and as `message`.
      const mention = await fixture.mention({
        text: "check the deploy",
        ts: THREAD_TS,
      });
      // Slack retries the `app_mention` when the first ack is late.
      await fixture.retry(mention.event, mention.eventId);
      await fixture.drain();

      const personMessages = (
        await fixture.events(slackConversationId(THREAD_TS))
      ).filter(
        (event) => event.type === "message" && event.payload["role"] === "user",
      );
      expect(personMessages).toHaveLength(1);
      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy looks fine."]);
    });
  });
});
