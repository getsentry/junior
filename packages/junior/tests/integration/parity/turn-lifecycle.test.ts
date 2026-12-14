import { http } from "msw";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { SLACK_STOP_ACK } from "@/chat/ingress/slack-stop";
import {
  createEngineFixture,
  ENGINES,
  type ThreadEvent,
  type Engine,
} from "../../fixtures/engine";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { mswServer } from "../../msw/server";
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

const startedTurns = (events: ThreadEvent[]) =>
  events.filter((event) => event.type === "turn_started");

const turnOutcomes = (events: ThreadEvent[]) =>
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

    describe("turn-lifecycle:slack-bang-stop", () => {
      it("stops the Turn on a `!stop` inside a thread message, as on `stop`", async () => {
        const fixture = await startRunningTurn(engine);

        await fixture.threadMessage({
          text: "please !stop now",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([SLACK_STOP_ACK]);
        expect(
          turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toEqual(["cancelled"]);
      });
    });

    describe("turn-lifecycle:stop-is-run-scoped", () => {
      it("runs and replies to the next Turn after a stop", async () => {
        const fixture = await startRunningTurn(engine);
        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();
        fixture.model.reply("The deploy finished.");

        await fixture.mention({
          text: "is it done now?",
          ts: LAST_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "Stopped.",
          "The deploy finished.",
        ]);
        expect(
          turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
        ).toEqual(["cancelled", "success"]);
      });
    });

    describe("turn-lifecycle:other-source-steering-stays-pending", () => {
      it("runs a dashboard message sent during a Slack Turn in its own Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        const reply = heldReply(REPLY);
        fixture.model.reply(reply, "WEB-DONE");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await reply.requested;
        const threadId = fixture.conversationId(THREAD_TS);
        await fixture.webJoin(threadId);
        await fixture.webMessage({
          text: "WEB-STEER",
          conversationId: threadId,
        });
        const pending = await fixture.events(threadId);
        reply.release();
        await fixture.drain();

        expect(startedTurns(pending)).toHaveLength(1);
        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(2);
        expect(messageTexts(prompts[0]!).join()).not.toContain("WEB-STEER");
        expect(messageTexts(prompts[1]!).join()).toContain("WEB-STEER");
        expect(startedTurns(await fixture.events(threadId))).toHaveLength(2);
      });
    });

    describe("turn-lifecycle:held-input-reaches-next-turn", () => {
      it("gives the next person Turn a timer that fired while stopped", async () => {
        const fixture = await startRunningTurn(engine);
        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();
        await fixture.timerFires({
          conversationId: fixture.conversationId(THREAD_TS),
          intent: "TIMER-HELD",
        });
        await fixture.drain();
        const whileStopped = fixture.model.agentRequests();
        fixture.model.reply("Back.");

        await fixture.mention({
          text: "anything new?",
          ts: LAST_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(whileStopped).toBe(1);
        expect(
          messageTexts(fixture.model.agentPrompts().at(-1)!).join("\n"),
        ).toContain("TIMER-HELD");
      });
    });

    describe("turn-lifecycle:stop-holds-automated-input", () => {
      it("saves a timer that fires while stopped as a skipped message", async () => {
        const fixture = await startRunningTurn(engine);
        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        await fixture.drain();
        const threadId = fixture.conversationId(THREAD_TS);
        await fixture.timerFires({
          conversationId: threadId,
          intent: "TIMER-HELD",
        });
        await fixture.drain();

        const skipped = (await fixture.events(threadId)).flatMap((event) => {
          const meta = z
            .object({
              skippedReason: z.string(),
              eventType: z.string(),
              eventWatchId: z.string(),
              trustedSummary: z.string(),
            })
            .safeParse(event.payload["meta"]);
          return event.type === "message" && meta.success ? [meta.data] : [];
        });
        expect(skipped).toEqual([
          {
            skippedReason: "stopped conversation",
            eventType: "timer.fired",
            eventWatchId: expect.any(String),
            trustedSummary: "Timer elapsed.",
          },
        ]);
        expect(fixture.model.agentRequests()).toBe(1);
      });

      it("keeps a timer that waits in a Turn of its own at the stop, as a note for the next person Turn", async () => {
        // With no Event wait, the timer takes a Turn of its own at once.
        const fixture = await createEngineFixture({
          engine,
          limits: { eventWaitMs: 0 },
        });
        fixture.model.reply(REPLY, "Back.");
        // The first reply's post waits, so on core the next Turn waits for
        // the first Turn's end work and does not start.
        let posted!: () => void;
        const postRequested = new Promise<void>((resolve) => {
          posted = resolve;
        });
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        mswServer.use(
          http.post(
            "https://slack.com/api/chat.postMessage",
            async () => {
              posted();
              await released;
              // Falls through to the Slack handler, which records the post.
              return undefined;
            },
            { once: true },
          ),
        );
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await postRequested;
        const threadId = fixture.conversationId(THREAD_TS);
        await fixture.settleNewWork(() =>
          fixture.timerFires({
            conversationId: threadId,
            intent: "TIMER-QUEUED",
          }),
        );
        // On core, a timer that still waits for placement would pass without
        // the fix in src/core/turn/schedule.ts:stopTurnsInTransaction. Main
        // has no core inputs.
        const [, timer] = await fixture.turnInputs(threadId);
        expect(Boolean(timer?.turnId)).toBe(engine === "core");
        await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
        release();
        await fixture.drain();

        await fixture.mention({
          text: "anything new?",
          ts: LAST_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(2);
        const prompt = messageTexts(fixture.model.agentPrompts().at(-1)!).join(
          "\n",
        );
        expect(prompt.split("TIMER-QUEUED")).toHaveLength(2);
      });
    });

    describe("turn-lifecycle:person-input-before-events", () => {
      it("runs a waiting person's message before an earlier timer", async () => {
        const fixture = await createEngineFixture({ engine });
        const reply = heldReply(REPLY);
        fixture.model.reply(reply, "PERSON-DONE", "TIMER-DONE");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await reply.requested;
        const threadId = fixture.conversationId(THREAD_TS);
        await fixture.timerFires({
          conversationId: threadId,
          intent: "TIMER-FIRST",
        });
        await fixture.slackEvent({
          type: "app_mention",
          user: "U0OTHER",
          text: `<@${TEST_BOT_USER_ID}> OTHER-ASK`,
          channel: TEST_CHANNEL_ID,
          ts: fixture.slackTs(LATER_TS),
          thread_ts: fixture.slackTs(THREAD_TS),
          event_ts: fixture.slackTs(LATER_TS),
        });
        reply.release();
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const lastTexts = fixture.model
          .agentPrompts()
          .map((prompt) => messageTexts(prompt).at(-1) ?? "");
        expect(lastTexts).toHaveLength(3);
        expect(lastTexts[1]).toContain("OTHER-ASK");
        expect(lastTexts[2]).toContain("TIMER-FIRST");
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          REPLY,
          "PERSON-DONE",
          "TIMER-DONE",
        ]);
      });
    });

    describe("turn-lifecycle:person-input-skips-event-delay", () => {
      it("runs a person's message at once while a timer waits out its delay", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(REPLY, "PERSON-DONE", "TIMER-DONE");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await fixture.drain();
        const threadId = fixture.conversationId(THREAD_TS);
        await fixture.timerFires({
          conversationId: threadId,
          intent: "TIMER-WAITS",
        });
        await fixture.mention({
          text: "PERSON-NOW",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        // The person's Turn ran without waiting for the timer's delay.
        expect(fixture.model.agentPrompts()).toHaveLength(2);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY, "PERSON-DONE"]);

        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(3);
        expect(messageTexts(prompts[2]!).at(-1)).toContain("TIMER-WAITS");
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          REPLY,
          "PERSON-DONE",
          "TIMER-DONE",
        ]);
      });
    });

    describe("turn-lifecycle:event-burst-window", () => {
      it("waits 5 s longer for each extra Event of a burst, then runs one Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(REPLY, "BURST-DONE");
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await fixture.drain();
        const threadId = fixture.conversationId(THREAD_TS);
        for (const intent of ["BURST-1", "BURST-2", "BURST-3"]) {
          await fixture.timerFires({ conversationId: threadId, intent });
        }
        await fixture.drain();
        // Three Events wait 30 s plus 5 s for each of the two extra ones.
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000 + 1);
        await fixture.drain();
        expect(fixture.model.agentPrompts()).toHaveLength(1);

        await fixture.advanceTime(10);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(2);
        // Main writes the burst as one `<task>` with a group per Watch.
        const tasks = messageTexts(prompts[1]!).filter((text) =>
          text.startsWith("<task"),
        );
        expect(tasks).toHaveLength(1);
        expect(tasks[0]).toMatch(/^<task>\nYou received 3 events\./);
        for (const intent of ["BURST-1", "BURST-2", "BURST-3"]) {
          expect(tasks[0]).toContain(`<instructions>${intent}</instructions>`);
        }
        expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY, "BURST-DONE"]);

        // The next Turn's history keeps the batch as one message.
        fixture.model.reply("NEXT-DONE");
        await fixture.mention({
          text: "anything new?",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        const history = messageTexts(fixture.model.agentPrompts().at(-1)!);
        expect(history.filter((text) => text.startsWith("<task"))).toEqual(
          tasks,
        );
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

      // A 503 asks Slack to retry, and the redelivery runs the mention once.
      describe("intake:slack-message-persisted-before-ack", () => {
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

          const events = await fixture.events(
            fixture.conversationId(THREAD_TS),
          );
          expect(startedTurns(events)).toHaveLength(1);
          expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
        });
      });
    });

    // Intended difference: a Slack stop applies by sent time on core, in
    // whole milliseconds, so core drops a mention in the stop's millisecond,
    // as it drops one sent before the stop. Main runs it.
    describe("turn-lifecycle:stop-sent-before-received-after", () => {
      /** Stop a Turn, then mention Junior; `gap` is the Slack ts step. */
      async function mentionAfterStop(gap: "1µs" | "1ms") {
        const fixture = await createEngineFixture({ engine });
        const steerTs = "1712345.000150";
        const labels = [THREAD_TS, steerTs, LATER_TS, LAST_TS];
        for (const [index, label] of labels.entries()) {
          const micros = (index + 1) * (gap === "1ms" ? 1_000 : 1);
          fixture.pinSlackTs(
            label,
            `1780001234.${String(micros).padStart(6, "0")}`,
          );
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
        return {
          turns: startedTurns(
            await fixture.events(fixture.conversationId(THREAD_TS)),
          ),
          posts: fixture.slackPosts(THREAD_TS),
        };
      }

      it("runs a mention 1 µs after a Slack stop on main, and drops it on core", async () => {
        const { turns, posts } = await mentionAfterStop("1µs");

        const runs = engine === "main";
        expect(turns).toHaveLength(runs ? 2 : 1);
        expect(posts.includes("ready")).toBe(runs);
      });

      it("runs a mention 1 ms after a Slack stop", async () => {
        const { turns, posts } = await mentionAfterStop("1ms");

        expect(turns).toHaveLength(2);
        expect(posts).toContain("ready");
      });
    });

    describe("turn-lifecycle:unstarted-turn-no-rows", () => {
      it("writes no row for a Slack mention that a stop drops unread", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step);
        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await step.requested;
        await fixture.mention({
          text: "and the logs",
          ts: LATER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.threadMessage({
          text: "stop",
          ts: LAST_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(
          events.flatMap((event) =>
            event.type === "message"
              ? [String(event.payload["text"])]
              : event.type === "turn_completed"
                ? [`turn_completed: ${String(event.payload["outcome"])}`]
                : [],
          ),
        ).toEqual(["check the deploy", "stop", "turn_completed: cancelled"]);
      });
    });

    describe("turn-lifecycle:stop-before-thread-joined", () => {
      it("runs a first mention whose bare `stop` comes before its Turn starts", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("ready");
        // Junior joins the thread when the Turn starts, so it does not see a
        // bare `stop` sent before that.
        await fixture.together(async () => {
          await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
          await fixture.threadMessage({
            text: "stop",
            ts: LATER_TS,
            threadTs: THREAD_TS,
          });
        });
        await fixture.drain();

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(turnOutcomes(events)).toEqual(["success"]);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["ready"]);
        expect(
          events.flatMap((event) =>
            event.type === "message" ? [String(event.payload["text"])] : [],
          ),
        ).toEqual(["check the deploy", "ready"]);
      });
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
