// When a Turn's tool-free message reaches Slack or the web transcript: main
// posts or stores it as soon as the model sends it, before the Turn's next
// model request ends.
import { describe, expect, it } from "vitest";
import { heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.002100";
const STEER_TS = "1712345.002200";

describe.each(ENGINES)(
  "mid-Turn delivery on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("delivery:reply-each-tool-free-message-delivered-mid-turn", () => {
      it("posts a tool-free message before the Turn's next model request ends", async () => {
        const fixture = await createEngineFixture({ engine });
        const first = heldReply("FIRST-ANSWER");
        const second = heldReply("SECOND-ANSWER");
        fixture.model.reply(first.step, second.step);

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await first.requested;
        // The author's next message steers the running Turn, so the Turn
        // asks the model again after its tool-free message.
        await fixture.mention({
          text: "and the canary?",
          ts: STEER_TS,
          threadTs: THREAD_TS,
        });
        first.release();
        await second.requested;

        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(
          events.filter((event) => event.type === "turn_started"),
        ).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["FIRST-ANSWER"]);

        second.release();
        await fixture.drain();
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "FIRST-ANSWER",
          "SECOND-ANSWER",
        ]);
      });
    });

    describe("delivery:web-reply-each-tool-free-message-stored-mid-turn", () => {
      it("stores a web Turn's tool-free message before the Turn's next model request ends", async () => {
        const fixture = await createEngineFixture({ engine });
        const first = heldReply("FIRST-ANSWER");
        const second = heldReply("SECOND-ANSWER");
        fixture.model.reply(first.step, second.step);
        const threadId = await fixture.webMessage({
          text: "check the deploy",
        });
        const transcript = async () =>
          (await fixture.events(threadId)).flatMap((event) =>
            event.type === "message"
              ? [
                  `${String(event.payload["role"])}: ${String(event.payload["text"])}`,
                ]
              : [],
          );
        await first.requested;
        await fixture.webMessage({
          conversationId: threadId,
          text: "and the canary?",
        });
        first.release();
        await second.requested;

        expect(await transcript()).toEqual([
          "user: check the deploy",
          "assistant: FIRST-ANSWER",
          "user: and the canary?",
        ]);

        second.release();
        await fixture.drain();
        expect(await transcript()).toEqual([
          "user: check the deploy",
          "assistant: FIRST-ANSWER",
          "user: and the canary?",
          "assistant: SECOND-ANSWER",
        ]);
      });
    });

    describe("delivery:failure-mid-turn-reply-rejected-ends-turn", () => {
      it("fails the Turn when Slack refuses its mid-Turn message, and runs the steering message as its own Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        const first = heldReply("FIRST-ANSWER");
        fixture.model.reply(first.step, "SECOND-ANSWER");
        queueSlackApiError("chat.postMessage", { error: "channel_not_found" });

        await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
        await first.requested;
        await fixture.mention({
          text: "and the canary?",
          ts: STEER_TS,
          threadTs: THREAD_TS,
        });
        first.release();
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "FIRST-ANSWER",
          expect.stringMatching(/^I ran into an internal error/),
          "SECOND-ANSWER",
        ]);
        const events = await fixture.events(fixture.conversationId(THREAD_TS));
        expect(
          events.flatMap((event) =>
            event.type === "turn_started"
              ? ["turn_started"]
              : event.type === "turn_failed"
                ? [`turn_failed:${String(event.payload["failureCode"])}`]
                : event.type === "turn_completed"
                  ? [`turn_completed:${String(event.payload["outcome"])}`]
                  : [],
          ),
        ).toEqual([
          "turn_started",
          "turn_failed:delivery_failed",
          "turn_started",
          "turn_completed:success",
        ]);
      });
    });
  },
);
