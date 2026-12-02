// The Slack receipt of a Turn: ingress adds the processing reaction to the
// person's message, and the Turn's end settles it. Each test reads the
// reactions that are left on the message.
import { describe, expect, it } from "vitest";
import { heldReply } from "../../fixtures/ai-gateway";
import { coreGap, createEngineFixture, ENGINES } from "../../fixtures/engine";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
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
    });
  },
);
