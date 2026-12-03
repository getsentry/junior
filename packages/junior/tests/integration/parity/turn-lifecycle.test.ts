import { describe, expect, it } from "vitest";
import { SLACK_STOP_ACK } from "@/chat/ingress/slack-stop";
import {
  coreGap,
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
const LAST_TS = "1712345.000300";
const REPLY = "Here is the deploy status.";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const stopAcks = (fixture: Fixture) =>
  fixture.slackPosts(THREAD_TS).filter((text) => text === SLACK_STOP_ACK);

const startedTurns = (events: ConversationEvent[]) =>
  events.filter((event) => event.type === "turn_started");

const turnOutcomes = (events: ConversationEvent[]) =>
  events
    .filter((event) => event.type === "turn_completed")
    .map((event) => event.payload["outcome"]);

/** Start a Turn whose model reply waits until the Turn stops. */
async function startRunningTurn(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const reply = heldReply(REPLY);
  fixture.model.reply(reply);
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await reply.requested;
  return fixture;
}

describe.each(ENGINES)(
  "Turn lifecycle on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("turn-lifecycle:slack-stop-ends-running-turn", () => {
      it("ends the Turn with no reply on `stop`", async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.threadMessage({
          text: "stop",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain(REPLY);
        expect(
          turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toEqual(["cancelled"]);
      });

      it("ends the Turn with no reply on the stop button", async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.stopButton({
          eventTs: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain(REPLY);
        expect(
          turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toEqual(["cancelled"]);
      });
    });

    describe("model-prompt:stopped-turn-input-kept", () => {
      it("gives the next Turn the input of a Turn stopped during its model call", async () => {
        const fixture = await startRunningTurn(engine);
        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();
        fixture.model.reply("You asked about the deploy.");

        await fixture.mention({
          text: "what did I ask?",
          ts: LAST_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const next = messageTexts(fixture.model.agentPrompts().at(-1)!).join(
          "\n",
        );
        expect(next).toContain("check the deploy");
        expect(next).toContain("what did I ask?");
      });
    });

    describe("turn-lifecycle:slack-batch-same-owner", () => {
      it("answers a person's inputs that wait together in one Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("The deploy and the logs look fine.");

        await fixture.together(async () => {
          await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
          await fixture.mention({
            text: "and the logs",
            ts: "1712345.000200",
            threadTs: THREAD_TS,
          });
        });
        await fixture.drain();

        const turns = (
          await fixture.events(fixture.conversationId(THREAD_TS))
        ).filter((event) => event.type === "turn_started");
        expect(turns).toHaveLength(1);
        expect(turns[0]?.payload["inputMessageIds"]).toHaveLength(2);
        expect(fixture.model.agentRequests()).toBe(1);
        const prompt = messageTexts(fixture.model.agentPrompts()[0]!).join();
        expect(prompt).toContain("check the deploy");
        expect(prompt).toContain("and the logs");
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "The deploy and the logs look fine.",
        ]);
      });
    });

    describe("turn-lifecycle:duplicate-input-once", () => {
      it("starts no second Turn for a redelivery that arrives while the Turn runs", async () => {
        const fixture = await createEngineFixture({ engine });
        const reply = heldReply(REPLY);
        fixture.model.reply(reply);
        const mention = await fixture.mention({
          text: "check the deploy",
          ts: THREAD_TS,
        });
        await reply.requested;

        await fixture.retry(mention.event, mention.eventId);
        reply.release();
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(startedTurns(events)).toHaveLength(1);
        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      });

      it("sends a new wake for a redelivery whose first wake was lost", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(REPLY);
        const mention = {
          type: "app_mention",
          user: TEST_USER_ID,
          text: `<@${TEST_BOT_USER_ID}> check the deploy`,
          channel: TEST_CHANNEL_ID,
          ts: fixture.slackTs(THREAD_TS),
          event_ts: fixture.slackTs(THREAD_TS),
        };
        // The input is saved, but its wake fails, so Slack is asked to retry.
        fixture.failNextWake();
        await expect(fixture.slackEvent(mention)).rejects.toThrow("503");
        await fixture.drain();
        expect(fixture.model.agentRequests()).toBe(0);

        await fixture.retry(mention, "EvLOSTWAKE");
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(startedTurns(events)).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      });
    });

    describe("Slack stop cutoff within one millisecond", () => {
      // Input sent after a Slack stop runs. Slack ts count microseconds, but
      // core compares sent times in whole milliseconds, so a mention in the
      // stop's millisecond counts as sent at the stop and drops. The eval
      // agent's Slack mock sends the messages of a test 1 µs apart.
      it(
        "runs a mention sent a microsecond after a Slack stop",
        coreGap(engine),
        async () => {
          const fixture = await createEngineFixture({ engine });
          const steerTs = "1712345.000150";
          for (const [index, label] of [
            THREAD_TS,
            steerTs,
            LATER_TS,
            LAST_TS,
          ].entries()) {
            fixture.pinSlackTs(label, `1780001234.00000${index + 1}`);
          }
          const reply = heldReply(REPLY);
          fixture.model.reply(reply);
          await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
          await reply.requested;
          await fixture.mention({
            text: "also list the affected regions",
            ts: steerTs,
            threadTs: THREAD_TS,
          });
          await fixture.threadMessage({
            text: "stop",
            ts: LATER_TS,
            threadTs: THREAD_TS,
          });
          await fixture.drain();
          fixture.model.reply("ready");

          await fixture.mention({
            text: "Reply with only the word ready.",
            ts: LAST_TS,
            threadTs: THREAD_TS,
          });
          await fixture.drain();

          const events = await fixture.events(
            fixture.conversationId(THREAD_TS),
          );
          expect(startedTurns(events)).toHaveLength(2);
          expect(fixture.slackPosts(THREAD_TS)).toContain("ready");
        },
      );
    });

    describe("turn-lifecycle:stop-no-work", () => {
      it("starts no Turn for a `stop` with nothing running", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(REPLY);
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await fixture.drain();

        await fixture.threadMessage({
          text: "stop",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(startedTurns(events)).toHaveLength(1);
        expect(fixture.model.agentRequests()).toBe(1);
      });
    });

    describe("turn-lifecycle:stop-dedupe", () => {
      it("stops once and acks once for a redelivered `stop`", async () => {
        const fixture = await startRunningTurn(engine);
        const eventId = await fixture.threadMessage({
          text: "stop",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        expect(stopAcks(fixture)).toHaveLength(1);

        await fixture.retry(
          {
            type: "message",
            channel_type: "channel",
            text: "stop",
            user: TEST_USER_ID,
            channel: TEST_CHANNEL_ID,
            ts: fixture.slackTs(LATER_TS),
            event_ts: fixture.slackTs(LATER_TS),
            thread_ts: fixture.slackTs(THREAD_TS),
          },
          eventId,
        );
        await fixture.drain();

        expect(stopAcks(fixture)).toHaveLength(1);
        expect(
          turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toEqual(["cancelled"]);
      });

      it("acks once for a repeated press of the stop button", async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();
        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();

        expect(stopAcks(fixture)).toHaveLength(1);
      });
    });

    describe("turn-lifecycle:slack-stop-ack", () => {
      it("replies once to the `stop` keyword and clears the status", async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.threadMessage({
          text: "stop",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(stopAcks(fixture)).toHaveLength(1);
        expect(
          slackApiOutbox
            .calls("assistant.threads.setStatus")
            .filter((call) => call.params["status"] === ""),
        ).not.toEqual([]);
      });

      it("acks the stop button only when work stopped", async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();
        expect(stopAcks(fixture)).toHaveLength(1);

        await fixture.stopButton({ eventTs: LAST_TS, threadTs: THREAD_TS });
        await fixture.drain();
        expect(stopAcks(fixture)).toHaveLength(1);
      });
    });

    describe("turn-lifecycle:slack-unmentioned-defers", () => {
      it("keeps a thread message with no mention out of the running Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, REPLY, "Later.");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;

        await fixture.threadMessage({
          text: "also look at the logs",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        step.release();
        await fixture.drain();

        // The running Turn's second model request has no trace of it.
        const second = messageTexts(fixture.model.agentPrompts()[1]!).join();
        expect(second).not.toContain("also look at the logs");
        expect(fixture.slackPosts(THREAD_TS)[0]).toBe(REPLY);
      });
    });
  },
);
