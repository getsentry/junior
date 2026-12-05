// The thread context of a Slack Turn: the thread's replies with no mention
// that the model has not seen, in one evidence-only block before the input.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const FIRST_CHATTER_TS = "1712345.000200";
const SECOND_MENTION_TS = "1712345.000300";
const LATER_CHATTER_TS = "1712345.000400";
const THIRD_MENTION_TS = "1712345.000500";
const APP_ALERT = "Deploy failed: OOM on pod-42. Service: checkout.";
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

      it("shows the first Turn the app message that the thread is under", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("It names checkout.");

        fixture.appMessage({ text: APP_ALERT, ts: THREAD_TS });
        await fixture.mention({
          text: "Which service does this alert name?",
          ts: FIRST_CHATTER_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const [context, ...others] = threadContexts(fixture, 0);
        expect(others).toEqual([]);
        expect(context).toContain(APP_ALERT);
        expect(context).not.toContain("Which service");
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
