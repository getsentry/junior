// The thread context of a Slack Turn: the thread's replies with no mention
// that the model has not seen, in one evidence-only block before the input.
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { LOST_WORKER, messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_BOT_USER_ID } from "../../fixtures/slack/factories/ids";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
// The engine fixture's Slack workspace.
const SLACK_TEAM_ID = "T123";
const FIRST_CHATTER_TS = "1712345.000200";
const SECOND_MENTION_TS = "1712345.000300";
const LATER_CHATTER_TS = "1712345.000400";
const THIRD_MENTION_TS = "1712345.000500";
const APP_ALERT = "Deploy failed: OOM on pod-42. Service: checkout.";
// Past main's work lease, and past core's lease and the sweep's stall time.
const WORKER_LEASE_GONE_SECONDS = 601;
// Eight replies at the cap of one Message pass the cap of the whole block.
const LONG_REPLY_COUNT = 8;
const LONG_REPLY_CHARS = 7_990;
const OMITTED_NOTE = "Older Messages of this thread are not shown.";
const MODEL_FAILS = {
  text: "",
  error: { status: 400, message: "Invalid request" },
};

/**
 * The thread context blocks of the agent model's request at `index`, oldest
 * first. Earlier Turns' prompts, with their blocks, are in the history.
 */
function threadContexts(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  index: number,
): string[] {
  const text = messageTexts(fixture.model.agentPrompts()[index]!).join("\n");
  return text
    .split("<thread-context")
    .slice(1)
    .map((block) => block.split("</thread-context>")[0]!);
}

describe.each(ENGINES)(
  "Slack thread context on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("model-prompt:slack-thread-context", () => {
      it("shows the replies with no mention since the previous Turn, and not the inputs", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("First reply.", "Second reply.", "Third reply.");

        await fixture.mention({ text: "first request", ts: THREAD_TS });
        await fixture.drain();
        await fixture.threadMessage({
          text: "chatter between mentions",
          ts: FIRST_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.mention({
          text: "second request",
          ts: SECOND_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.threadMessage({
          text: "later chatter",
          ts: LATER_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.mention({
          text: "third request",
          ts: THIRD_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(threadContexts(fixture, 0)).toEqual([]);
        const [second] = threadContexts(fixture, 1);
        expect(second).toContain("chatter between mentions");
        expect(second).not.toContain("request");
        const third = threadContexts(fixture, 2);
        expect(third).toHaveLength(2);
        expect(third[1]).toContain("later chatter");
        expect(third[1]).not.toContain("chatter between mentions");
      });

      it("shows the first Turn the app message that the thread is under, and not the next Turn again", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("It names checkout.", "Yes.");

        fixture.appMessage({ text: APP_ALERT, ts: THREAD_TS });
        await fixture.mention({
          text: "Which service does this alert name?",
          ts: FIRST_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.mention({
          text: "Is it still failing?",
          ts: SECOND_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const [context, ...others] = threadContexts(fixture, 0);
        expect(others).toEqual([]);
        expect(context).toContain(APP_ALERT);
        expect(context).not.toContain("Which service");
        // The second request holds the first Turn's block in its history,
        // and no new one: the seeded alert is before its cursor.
        expect(threadContexts(fixture, 1)).toEqual([context]);
      });

      it("reads the thread's earlier messages with the token of the workspace's installation", async () => {
        // A multi-workspace app has no default bot token. Slack's OAuth
        // install saves each workspace's token, as the Slack adapter reads it.
        vi.stubEnv("SLACK_BOT_TOKEN", "");
        vi.stubEnv("SLACK_BOT_USER_TOKEN", "");
        const fixture = await createEngineFixture({ engine });
        await fixture.state.set(`slack:installation:${SLACK_TEAM_ID}`, {
          botToken: "xoxb-workspace-token",
          botUserId: TEST_BOT_USER_ID,
        });
        const tokens: Array<string | null> = [];
        mswServer.use(
          http.post(
            "https://slack.com/api/conversations.replies",
            ({ request }) => {
              tokens.push(request.headers.get("authorization"));
              // Falls through to the fixture's thread history.
              return undefined;
            },
          ),
        );
        fixture.model.reply("It names checkout.");

        fixture.appMessage({ text: APP_ALERT, ts: THREAD_TS });
        await fixture.mention({
          text: "Which service does this alert name?",
          ts: FIRST_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(threadContexts(fixture, 0)).toEqual([
          expect.stringContaining(APP_ALERT),
        ]);
        expect(new Set(tokens)).toEqual(
          new Set(["Bearer xoxb-workspace-token"]),
        );
      });
      it("shows only the newest replies that fit, with a note", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("First reply.", "Second reply.");

        await fixture.mention({ text: "first request", ts: THREAD_TS });
        await fixture.drain();
        for (let index = 0; index < LONG_REPLY_COUNT; index++) {
          await fixture.threadMessage({
            text: `reply-${index} ${"x".repeat(LONG_REPLY_CHARS)}`,
            ts: `1712345.0002${String(index).padStart(2, "0")}`,
            threadTs: THREAD_TS,
          });
        }
        await fixture.mention({
          text: "second request",
          ts: SECOND_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const [context] = threadContexts(fixture, 1);
        const prompt = messageTexts(fixture.model.agentPrompts()[1]!);
        expect(prompt.join("\n")).toContain(
          `</thread-context>\n${OMITTED_NOTE}`,
        );
        expect(context).toContain(`reply-${LONG_REPLY_COUNT - 1} `);
        expect(context).not.toContain("reply-0 ");
      });

      it("shows a retried Turn the replies since the previous Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("First reply.", LOST_WORKER, "Second reply.");

        await fixture.mention({ text: "first request", ts: THREAD_TS });
        await fixture.drain();
        await fixture.threadMessage({
          text: "chatter between mentions",
          ts: FIRST_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.mention({
          text: "second request",
          ts: SECOND_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        // Injected fault: the worker died, and its lease ends.
        await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
        await fixture.heartbeat();
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          "First reply.",
          "Second reply.",
        ]);
        const retried = threadContexts(fixture, 2);
        expect(retried.at(-1)).toContain("chatter between mentions");
      });
    });

    describe("delivery:reader-thread-context-cursor", () => {
      it("shows the next Turn the replies that a failed Turn covered", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("First reply.", MODEL_FAILS, "Third reply.");

        await fixture.mention({ text: "first request", ts: THREAD_TS });
        await fixture.drain();
        await fixture.threadMessage({
          text: "chatter between mentions",
          ts: FIRST_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.mention({
          text: "second request",
          ts: SECOND_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.mention({
          text: "third request",
          ts: THIRD_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(threadContexts(fixture, 1)[0]).toContain(
          "chatter between mentions",
        );
        const third = threadContexts(fixture, 2);
        expect(third).toHaveLength(2);
        expect(third[1]).toContain("chatter between mentions");
      });
    });
  },
);
