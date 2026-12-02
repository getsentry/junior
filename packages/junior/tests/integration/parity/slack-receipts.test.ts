// The Slack receipt of a Turn: ingress adds the processing reaction to the
// person's message, and the Turn's end settles it. Each test reads the
// reactions that are left on the message.
import { describe, expect, it } from "vitest";
import { heldReply } from "../../fixtures/ai-gateway";
import {
  coreGap,
  createEngineFixture,
  ENGINES,
  slackConversationId,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
const LAST_TS = "1712345.000300";
const PROCESSING_EMOJI = "eyes";
const PROCESSING = [PROCESSING_EMOJI];
const COMPLETED = ["white_check_mark"];

// The model's own reaction with the processing emoji.
const ADD_PROCESSING_REACTION = {
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: {
        tool_name: "addReaction",
        arguments: { emoji: PROCESSING_EMOJI },
      },
    },
  ],
};
const NO_REPLY = {
  text: "",
  toolCalls: [{ name: "noReply", arguments: {} }],
};
const MODEL_FAILS = {
  text: "",
  error: { status: 400, message: "Invalid request" },
};

const turnOutcomes = (events: ConversationEvent[]) =>
  events
    .filter((event) => event.type === "turn_completed")
    .map((event) => event.payload["outcome"]);

/** Start a Turn whose model reply waits until the Turn stops. */
async function startRunningTurn(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const reply = heldReply("Done.");
  fixture.model.reply(reply, "Later.");
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await reply.requested;
  return fixture;
}

describe.each(ENGINES)(
  "Slack receipts on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("delivery:slack-processing-reaction-lifecycle", () => {
      it("swaps the processing reaction for the completed reaction after the reply", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Done.");

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(COMPLETED);
      });

      it("swaps the reactions of a Turn that completes with no post", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(NO_REPLY);

        await fixture.mention({ text: "no reply needed", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(COMPLETED);
      });
    });

    describe("delivery:slack-processing-reaction-removed-on-failure-or-stop", () => {
      // Known core gap: main posts a rejected model request's error as the
      // Turn's reply, so the Turn completes and gets the completed
      // reaction. Core posts the same error, ends the Turn failed, and
      // removes the processing reaction.
      it(
        "shows the completed reaction after the error reply to a rejected model request",
        coreGap(engine),
        async () => {
          const fixture = await createEngineFixture({ engine });
          fixture.model.reply(MODEL_FAILS);

          await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
          await fixture.drain();

          expect(fixture.slackPosts(THREAD_TS)).toHaveLength(1);
          expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(COMPLETED);
        },
      );

      it("removes the processing reaction of a stopped Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        const reply = heldReply("Done.");
        fixture.model.reply(reply);
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await reply.requested;

        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain("Done.");
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual([]);
      });
    });

    describe("delivery:slack-processing-reaction-kept-by-addreaction", () => {
      it("keeps the processing reaction that the Turn added as its own, and posts no text", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(ADD_PROCESSING_REACTION, NO_REPLY);

        await fixture.mention({ text: "just ack this", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(PROCESSING);
      });

      it("keeps it when the Turn fails after adding it", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(ADD_PROCESSING_REACTION, MODEL_FAILS);

        await fixture.mention({ text: "just ack this", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(PROCESSING);
      });

      it("keeps it when the Turn's `addReaction` fails", async () => {
        const fixture = await createEngineFixture({ engine });
        const reaction = heldReply(ADD_PROCESSING_REACTION);
        fixture.model.reply(reaction, NO_REPLY);
        await fixture.mention({ text: "just ack this", ts: THREAD_TS });
        await reaction.requested;

        // The receipt is on, so Slack refuses only the Turn's own reaction.
        queueSlackApiError("reactions.add", { error: "invalid_name" });
        reaction.release();
        await fixture.drain();

        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(PROCESSING);
      });

      it("removes it when the Turn stops before its `addReaction` runs", async () => {
        const fixture = await createEngineFixture({ engine });
        const reaction = heldReply(ADD_PROCESSING_REACTION);
        fixture.model.reply(reaction);
        await fixture.mention({ text: "just ack this", ts: THREAD_TS });
        await reaction.requested;

        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual([]);
      });

      it("keeps only the receipt of the message it reacted to, and settles the Turn's others", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(ADD_PROCESSING_REACTION, NO_REPLY);

        await fixture.together(async () => {
          await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
          await fixture.mention({
            text: "just ack this",
            ts: LATER_TS,
            threadTs: THREAD_TS,
          });
        });
        await fixture.drain();

        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(COMPLETED);
        expect(fixture.slackReactionsShown(LATER_TS)).toEqual(PROCESSING);
      });

      it("keeps the receipt that a failed `addReaction` targeted when a newer message joins the Turn after it", async () => {
        const fixture = await createEngineFixture({ engine });
        const reaction = heldReply(ADD_PROCESSING_REACTION);
        const reply = heldReply("Done.");
        fixture.model.reply(reaction, reply, "Also done.");
        await fixture.mention({ text: "just ack this", ts: THREAD_TS });
        await reaction.requested;
        queueSlackApiError("reactions.add", { error: "invalid_name" });
        reaction.release();
        await reply.requested;

        await fixture.mention({
          text: "also check the deploy",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        reply.release();
        await fixture.drain();

        expect(
          turnOutcomes(await fixture.events(slackConversationId(THREAD_TS))),
        ).toEqual(["success"]);
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(PROCESSING);
        expect(fixture.slackReactionsShown(LATER_TS)).toEqual(COMPLETED);
      });
    });

    // Intended difference: core sends only a Turn's final reply, so it
    // throws away a final reply that missed a newer input and reruns the
    // step. Main posts both replies.
    describe("delivery:reply-input-during-final-reply", () => {
      it("posts the reply that missed a newer input and then the next one on main, and only the next one on core", async () => {
        const fixture = await createEngineFixture({ engine });
        const reply = heldReply("Done.");
        fixture.model.reply(reply, "Also done.");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await reply.requested;

        await fixture.mention({
          text: "and the logs",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        reply.release();
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual(
          engine === "main" ? ["Done.", "Also done."] : ["Also done."],
        );
      });
    });

    describe("turn-lifecycle:stop-clears-dropped-receipts", () => {
      it("clears the receipt of a waiting mention that a stop drops", async () => {
        const fixture = await startRunningTurn(engine);
        await fixture.mention({
          text: "and the logs",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });

        await fixture.stopButton({ eventTs: LAST_TS, threadTs: THREAD_TS });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(LATER_TS)).toEqual([]);
      });

      it("stops, and tries every receipt, when Slack refuses to clear one", async () => {
        const fixture = await startRunningTurn(engine);
        await fixture.mention({
          text: "and the logs",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        queueSlackApiError("reactions.remove", { error: "internal_error" });

        await fixture.stopButton({ eventTs: LAST_TS, threadTs: THREAD_TS });
        await fixture.drain();

        expect(
          turnOutcomes(await fixture.events(slackConversationId(THREAD_TS))),
        ).toEqual(["cancelled"]);
        expect(fixture.model.agentRequests()).toBe(1);
        // Each message got its removal call, though Slack refused one.
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual([]);
        expect(fixture.slackReactionsShown(LATER_TS)).toEqual([]);
      });
    });

    describe("intake:slack-receipt-kept-when-wake-fails", () => {
      it("keeps the receipt of a saved mention whose wake fails, and asks Slack to retry", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Done.");
        fixture.failNextWake();

        await expect(
          fixture.mention({ text: "check the deploy", ts: THREAD_TS }),
        ).rejects.toThrow("Slack webhook returned 503");
        await fixture.drain();

        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual(PROCESSING);
      });
    });

    // Intended difference: a stop applies by sent time on core, so core drops
    // a mention sent before the stop that arrives after it, and clears its
    // receipt. Main runs it. The fixture's Slack ts are all in 2024, so each
    // mention after the stop was sent before it.
    describe("turn-lifecycle:stop-sent-before-received-after", () => {
      describe("turn-lifecycle:stop-dropped-input-clears-receipt", () => {
        it("runs a mention sent before the stop on main, and drops it with its receipt on core", async () => {
          const fixture = await startRunningTurn(engine);
          await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
          await fixture.drain();

          await fixture.mention({
            text: "check it again",
            ts: LAST_TS,
            threadTs: THREAD_TS,
          });
          await fixture.drain();

          const runs = engine === "main";
          expect(fixture.model.agentRequests()).toBe(runs ? 2 : 1);
          expect(fixture.slackPosts(THREAD_TS).includes("Later.")).toBe(runs);
          expect(fixture.slackReactionsShown(LAST_TS)).toEqual(
            runs ? COMPLETED : [],
          );
        });
      });
    });
  },
);
