// With passive routing on, Junior decides whether to answer a message with
// no mention in a thread that it joined. The decision model's answers are
// scripted, so each test reads what people see: posts, receipts, and Turns.
import { describe, expect, it } from "vitest";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000700";
const CHATTER_TS = "1712345.000800";
const REPLY_TS = "1712345.000850";
const FOLLOW_UP_TS = "1712345.000900";
const LATER_TS = "1712345.001000";
const OTHER_USER = "U0OTHER";
const ANOTHER_USER = "U0THIRD";
const COMPLETED = ["white_check_mark"];

const turnsStarted = (events: ConversationEvent[]) =>
  events.filter((event) => event.type === "turn_started").length;

async function answeredThread(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    experimental: { "passive-routing": true },
  });
  fixture.model.reply("Deploy is done.");
  await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
  await fixture.drain();
  return fixture;
}

describe.each(ENGINES)(
  "passive routing on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:slack-passive-reply-classified", () => {
      it("starts no Turn for a thread message that the decision skips", async () => {
        const fixture = await answeredThread(engine);
        fixture.model.decide({ route: "stay_quiet" });

        await fixture.threadMessage({
          text: "nice, lunch after this?",
          ts: CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnsStarted(events)).toBe(1);
        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Deploy is done."]);
        expect(fixture.slackReactionsShown(CHATTER_TS)).toEqual([]);
      });

      it("answers a follow-up that the decision routes to Junior, with its receipt", async () => {
        const fixture = await answeredThread(engine);
        fixture.model.reply("Rolled it back.");
        fixture.model.decide({ route: "reply" });

        await fixture.threadMessage({
          text: "can you roll it back?",
          ts: FOLLOW_UP_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Deploy is done.",
          "Rolled it back.",
        ]);
        expect(fixture.slackReactionsShown(FOLLOW_UP_TS)).toEqual(COMPLETED);
      });

      it("leaves the thread when the decision opts out", async () => {
        const fixture = await answeredThread(engine);
        fixture.model.decide({ route: "unsubscribe" });

        await fixture.threadMessage({
          text: "junior, stop following this thread",
          ts: CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.threadMessage({
          text: "can you roll it back?",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnsStarted(events)).toBe(1);
        const posts = fixture.slackPosts(THREAD_TS);
        expect(posts).toHaveLength(2);
        expect(posts[1]).toContain("I'll stay out of this thread");
      });

      it("decides thread messages that arrive during a Turn after it ends", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "passive-routing": true },
        });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(
          step,
          "Checked the deploy.",
          "Checked the logs too.",
        );
        fixture.model.decide(
          { route: "stay_quiet" },
          { route: "stay_quiet" },
          { route: "reply" },
        );

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        await fixture.threadMessage({
          text: "lunch after this?",
          ts: CHATTER_TS,
          threadTs: THREAD_TS,
          user: OTHER_USER,
        });
        await fixture.threadMessage({
          text: "sure, noon works",
          ts: REPLY_TS,
          threadTs: THREAD_TS,
          user: ANOTHER_USER,
        });
        await fixture.threadMessage({
          text: "also check the logs",
          ts: FOLLOW_UP_TS,
          threadTs: THREAD_TS,
        });
        step.release();
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnsStarted(events)).toBe(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Checked the deploy.",
          "Checked the logs too.",
        ]);
        expect(
          messageTexts(fixture.model.agentPrompts()[2]!).join("\n"),
        ).toContain("also check the logs");
        expect(fixture.slackReactionsShown(CHATTER_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(REPLY_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(FOLLOW_UP_TS)).toEqual(COMPLETED);
      });
    });
  },
);
