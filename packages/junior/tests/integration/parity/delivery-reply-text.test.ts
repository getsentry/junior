// What a reply delivers: only cleaned text reaches Slack, a reply that was
// already delivered is not run or posted again, and `noReply` posts nothing.
import { describe, expect, it } from "vitest";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";

describe.each(ENGINES)("Reply text on %s", { timeout: 30_000 }, (engine) => {
  describe("delivery:reply-legacy-marker-and-thinking-stripped", () => {
    it("posts nothing for a legacy marker and strips leaked thinking", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        "[[NO_REPLY]]",
        "<thinking>The deploy log says green.</thinking>The deploy finished.",
      );

      await fixture.mention({ text: "anything new?", ts: THREAD_TS });
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS)).toEqual([]);

      await fixture.mention({
        text: "is the deploy done?",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
    });
  });

  describe("delivery:reply-already-delivered-not-repeated", () => {
    it("runs nothing and posts nothing when Slack resends a delivered mention", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");
      const mention = await fixture.mention({
        text: "is the deploy done?",
        ts: THREAD_TS,
      });
      await fixture.drain();

      await fixture.retry(mention.event, mention.eventId);
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
    });
  });

  describe("delivery:noreply-ends-turn-silently", () => {
    it("posts nothing for `noReply` and keeps its note out of the Messages", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply({
        text: "",
        toolCalls: [{ name: "noReply", arguments: { note: "QUIET-NOTE" } }],
      });

      await fixture.mention({ text: "anything new?", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(
        events
          .filter((event) => event.type === "message")
          .map((event) => event.payload["role"]),
      ).toEqual(["user"]);
      expect(
        events
          .filter((event) => event.type === "turn_completed")
          .map((event) => event.payload["outcome"]),
      ).toEqual(["no_reply"]);
    });
  });
});
