// With passive routing on, Junior decides whether to answer a message with
// no mention in a thread that it joined. The decision model's answers are
// scripted, so each test reads what people see: posts, receipts, and Turns.
import { describe, expect, it, vi } from "vitest";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000700";
const CHATTER_TS = "1712345.000800";
const REPLY_TS = "1712345.000850";
const FOLLOW_UP_TS = "1712345.000900";
const LATER_TS = "1712345.001000";
const OTHER_USER = "U0OTHER";
const ANOTHER_USER = "U0THIRD";
const COMPLETED = ["white_check_mark"];

// An MCP provider that each person signs in to.
const budgetPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      allowedTools: ["budget-echo"],
    },
  },
});

/** The skip reason of the Conversation's newest Message with `text`. */
function skipReason(events: ConversationEvent[], text: string): unknown {
  const message = [...events]
    .reverse()
    .find(
      (event) =>
        (event.type === "message" || event.type === "message_updated") &&
        event.payload["text"] === text,
    );
  const meta = message?.payload["meta"];
  return meta && typeof meta === "object" && "skippedReason" in meta
    ? meta.skippedReason
    : undefined;
}

const turnsStarted = (events: ConversationEvent[]) =>
  events.filter((event) => event.type === "turn_started").length;

/** A thread with passive routing whose first Turn waits after one step. */
async function runningThread(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    experimental: { "passive-routing": true },
  });
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE", "SECOND-DONE");
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await step.requested;
  return {
    fixture,
    /** The person replies in the thread while the Turn waits. */
    replyWhileRunning: async (text: string) => {
      await fixture.threadMessage({ text, ts: REPLY_TS, threadTs: THREAD_TS });
      step.release();
      await fixture.drain();
      const requests = fixture.model
        .agentPrompts()
        .map((prompt) =>
          messageTexts(prompt).some((each) =>
            each.includes(text.replace(/^!! /, "")),
          ),
        );
      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      return {
        requests,
        turns: turnsStarted(events),
        posts: fixture.slackPosts(THREAD_TS),
      };
    },
  };
}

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
        // No Turn ran for the message, and the heartbeat indexes it.
        const conversationId = fixture.conversationId(THREAD_TS);
        expect(await fixture.unindexedEvents(conversationId)).not.toEqual([]);
        await fixture.heartbeat();
        await fixture.drain();
        expect(await fixture.unindexedEvents(conversationId)).toEqual([]);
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
        const prompt = messageTexts(fixture.model.agentPrompts()[2]!).join(
          "\n",
        );
        expect(prompt).toContain("also check the logs");
        // As main's worker, a skipped message names its author with their
        // Slack profile in the thread context.
        expect(prompt).toContain(
          `author_id="${OTHER_USER}" author_name="Test User"`,
        );
        expect(fixture.slackReactionsShown(CHATTER_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(REPLY_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(FOLLOW_UP_TS)).toEqual(COMPLETED);
      });

      // A skipped message counts in the next decision, so a terse "why"
      // after chatter is not a follow-up to Junior's reply.
      it("decides each held batch with the skips saved before it", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "passive-routing": true },
        });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "Checked the deploy.");
        fixture.model.decide({ route: "stay_quiet" }, { route: "stay_quiet" });

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        await fixture.threadMessage({
          text: "lunch after this?",
          ts: CHATTER_TS,
          threadTs: THREAD_TS,
          user: OTHER_USER,
        });
        await fixture.threadMessage({
          text: "why",
          ts: FOLLOW_UP_TS,
          threadTs: THREAD_TS,
        });
        step.release();
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnsStarted(events)).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Checked the deploy."]);
        expect(skipReason(events, "why")).toEqual(expect.any(String));
        expect(fixture.slackReactionsShown(FOLLOW_UP_TS)).toEqual([]);
      });

      // A message after one that Junior answers waits for that answer.
      it("decides a held batch after the Turn that an earlier batch started", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "passive-routing": true },
        });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "Checked the deploy.", "Logs are clean.");
        fixture.model.decide({ route: "reply" }, { route: "stay_quiet" });

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        await fixture.threadMessage({
          text: "can you check the logs too?",
          ts: FOLLOW_UP_TS,
          threadTs: THREAD_TS,
        });
        await fixture.threadMessage({
          text: "lunch after this?",
          ts: LATER_TS,
          threadTs: THREAD_TS,
          user: OTHER_USER,
        });
        step.release();
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnsStarted(events)).toBe(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Checked the deploy.",
          "Logs are clean.",
        ]);
        expect(
          messageTexts(fixture.model.agentPrompts()[2]!).join("\n"),
        ).not.toContain("lunch after this?");
        expect(skipReason(events, "lunch after this?")).toEqual(
          expect.any(String),
        );
      });

      // Main ends the live Turn when it waits for a sign-in, so its worker
      // decides the messages that came meanwhile.
      it("decides a thread message that came while the Turn started its sign-in wait", async () => {
        vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
        const fixture = await createEngineFixture({
          engine,
          experimental: { "passive-routing": true },
          plugins: [budgetPlugin],
        });
        const step = heldReply({
          text: "",
          toolCalls: [
            {
              name: "searchMcpTools",
              arguments: {
                provider: EVAL_MCP_AUTH_PROVIDER,
                intent: "look up the budget",
              },
            },
          ],
        });
        fixture.model.reply(step);
        fixture.model.decide({ route: "stay_quiet" });

        await fixture.mention({ text: "what's the budget?", ts: THREAD_TS });
        await step.requested;
        await fixture.threadMessage({
          text: "lunch after this?",
          ts: CHATTER_TS,
          threadTs: THREAD_TS,
          user: OTHER_USER,
        });
        step.release();
        await fixture.drain();

        expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(skipReason(events, "lunch after this?")).toBe(
          "side_conversation:stay_quiet p=1.00",
        );
      });

      // An accepted input whose Turn does not exist yet holds the decision
      // until its Turn ends, so "why?" follows that Turn's reply.
      it("decides a thread message after the Turn of an input that waits", async () => {
        const fixture = await answeredThread(engine);
        fixture.model.reply("Logs are clean.", "The deploy finished first.");
        fixture.model.decide({ route: "stay_quiet" });

        await fixture.wakesWait(async () => {
          await fixture.mention({
            text: "check the logs",
            ts: FOLLOW_UP_TS,
            threadTs: THREAD_TS,
          });
          await fixture.threadMessage({
            text: "why?",
            ts: LATER_TS,
            threadTs: THREAD_TS,
          });
        });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnsStarted(events)).toBe(3);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Deploy is done.",
          "Logs are clean.",
          "The deploy finished first.",
        ]);
      });

      // A reply that waits to send holds the decision, so "why?" right
      // after it is a follow-up to Junior.
      it("decides a thread message after Junior's pending reply is sent", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "passive-routing": true },
        });
        fixture.model.reply("Deploy is done.", "It finished at noon.");
        fixture.model.decide({ route: "stay_quiet" });

        await fixture.postsWait(async (posted) => {
          await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
          await posted;
          await fixture.threadMessage({
            text: "why?",
            ts: FOLLOW_UP_TS,
            threadTs: THREAD_TS,
          });
        });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnsStarted(events)).toBe(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Deploy is done.",
          "It finished at noon.",
        ]);
      });
    });
    describe("turn-lifecycle:slack-bang-bang-override", () => {
      it("gives the author's `!!` reply without a mention to the running Turn", async () => {
        const { replyWhileRunning } = await runningThread(engine);

        const { requests, turns, posts } =
          await replyWhileRunning("!! BANG-STEER");

        expect(turns).toBe(1);
        expect(requests).toEqual([false, true]);
        expect(posts).toEqual(["FIRST-DONE"]);
      });
    });

    describe("intake:slack-delivery-mode", () => {
      it("defers a reply without `!!` to a Turn after the running one", async () => {
        const { fixture, replyWhileRunning } = await runningThread(engine);
        fixture.model.decide({ route: "reply" });

        const { requests, turns, posts } =
          await replyWhileRunning("DEFERRED-REPLY");

        expect(turns).toBe(2);
        expect(requests).toEqual([false, false, true]);
        expect(posts).toEqual(["FIRST-DONE", "SECOND-DONE"]);
      });
    });
  },
);
