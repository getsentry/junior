// Turn owners: inputs from different Actors never share a Turn, so each
// Turn acts with one Actor's credentials.
import { describe, expect, it } from "vitest";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
} from "../../fixtures/slack/factories/ids";

const THREAD_TS = "1712345.000900";
const B1_TS = "1712345.001000";
const A2_TS = "1712345.001100";
const A1 = "check the deploy";
const B1 = "check the billing service";
const A2 = "and the logs";
const OTHER_USER_ID = "UOTHERPERSON";

const otherPersonMention = (fixture: Fixture) => ({
  type: "app_mention",
  user: OTHER_USER_ID,
  text: `<@${TEST_BOT_USER_ID}> ${B1}`,
  channel: TEST_CHANNEL_ID,
  ts: fixture.slackTs(B1_TS),
  event_ts: fixture.slackTs(B1_TS),
  thread_ts: fixture.slackTs(THREAD_TS),
});

const turnOutcomes = (events: ConversationEvent[]) =>
  events
    .filter((event) => event.type === "turn_completed")
    .map((event) => event.payload["outcome"]);

describe.each(ENGINES)("Turn owners on %s", { timeout: 60_000 }, (engine) => {
  describe("turn-lifecycle:never-mix-owners", () => {
    it("runs A1 B1 A2 as three Turns in arrival order", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("A1 done.", "B1 done.", "A2 done.");

      await fixture.together(async () => {
        await fixture.mention({ text: A1, ts: THREAD_TS });
        await fixture.slackEvent(otherPersonMention(fixture));
        await fixture.mention({ text: A2, ts: A2_TS, threadTs: THREAD_TS });
      });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(
        events.filter((event) => event.type === "turn_started"),
      ).toHaveLength(3);
      const prompts = fixture.model
        .agentPrompts()
        .map((prompt) => messageTexts(prompt).join("\n"));
      expect(prompts).toHaveLength(3);
      expect(prompts[0]).toContain(A1);
      expect(prompts[0]).not.toContain(B1);
      expect(prompts[0]).not.toContain(A2);
      expect(prompts[1]).toContain(B1);
      expect(prompts[1]).not.toContain(A2);
      expect(prompts[2]).toContain(A2);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "A1 done.",
        "B1 done.",
        "A2 done.",
      ]);
    });

    // Another person's mention stops the running Turn at its next step, and
    // their own Turn runs next.
    it("stops a running Turn at its next step for another person's mention", async () => {
      const fixture = await createEngineFixture({ engine });
      const first = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      fixture.model.reply(first, "B1 done.");

      await fixture.mention({ text: A1, ts: THREAD_TS });
      await first.requested;
      await fixture.slackEvent(otherPersonMention(fixture));
      first.release();
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(turnOutcomes(events)).toEqual(["cancelled", "success"]);
      const prompts = fixture.model
        .agentPrompts()
        .map((prompt) => messageTexts(prompt).join("\n"));
      expect(prompts).toHaveLength(2);
      expect(prompts[0]).not.toContain(B1);
      expect(prompts[1]).toContain(B1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["B1 done."]);
    });
  });
});
