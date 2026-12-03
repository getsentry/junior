// Non-mention replies in a Slack thread that Junior is in, with the
// experimental passive routing on, on each engine: the decision model's
// choice to reply, and how a running Turn takes the reply.
import { describe, expect, it } from "vitest";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  coreGap,
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const REPLY_TS = "1712345.000200";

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
      const turns = (
        await fixture.events(fixture.conversationId(THREAD_TS))
      ).filter((event) => event.type === "turn_started");
      return { requests, turns, posts: fixture.slackPosts(THREAD_TS) };
    },
  };
}

/** A thread with passive routing whose first Turn ended. */
async function idleThread(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    experimental: { "passive-routing": true },
  });
  fixture.model.reply("FIRST-DONE", "SECOND-DONE");
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await fixture.drain();
  return {
    fixture,
    reply: async (text: string) => {
      await fixture.threadMessage({ text, ts: REPLY_TS, threadTs: THREAD_TS });
      await fixture.drain();
      return fixture.slackPosts(THREAD_TS);
    },
  };
}

describe.each(ENGINES)(
  "Slack passive routing on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:slack-bang-bang-override", () => {
      it("gives the author's `!!` reply without a mention to the running Turn", async () => {
        const { replyWhileRunning } = await runningThread(engine);

        const { requests, turns, posts } =
          await replyWhileRunning("!! BANG-STEER");

        expect(turns).toHaveLength(1);
        expect(requests).toEqual([false, true]);
        expect(posts).toEqual(["FIRST-DONE"]);
      });
    });

    describe("intake:slack-delivery-mode", () => {
      it("defers a reply without `!!` to a Turn after the running one", async () => {
        const { fixture, replyWhileRunning } = await runningThread(engine);
        await fixture.model.decide("DEFERRED-REPLY", { route: "reply" });

        const { requests, turns, posts } =
          await replyWhileRunning("DEFERRED-REPLY");

        expect(turns).toHaveLength(2);
        expect(requests).toEqual([false, false, true]);
        expect(posts).toEqual(["FIRST-DONE", "SECOND-DONE"]);
      });
    });

    describe("intake:slack-passive-reply-classified", () => {
      it("starts a Turn for a reply that the decision model routes to Junior", async () => {
        const { fixture, reply } = await idleThread(engine);
        await fixture.model.decide("ROUTED-REPLY", { route: "reply" });

        expect(await reply("ROUTED-REPLY")).toEqual([
          "FIRST-DONE",
          "SECOND-DONE",
        ]);
      });

      // Core asks no decision model, so every passive reply starts a Turn.
      it(
        "starts no Turn for a reply that the decision model keeps quiet",
        coreGap(engine),
        async () => {
          const { fixture, reply } = await idleThread(engine);
          await fixture.model.decide("QUIET-REPLY", { route: "stay_quiet" });

          expect(await reply("QUIET-REPLY")).toEqual(["FIRST-DONE"]);
        },
      );
    });
  },
);
