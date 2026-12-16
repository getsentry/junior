import { describe, expect, it } from "vitest";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.001700";
const REPLY_TS = "1712345.001800";
const OTHER_USER = "U0OTHER";

async function replyWhileRunning(
  engine: Engine,
  reply: { text: string; user?: string },
  decide?: "reply" | "stay_quiet",
) {
  const fixture = await createEngineFixture({
    engine,
    experimental: { "passive-routing": true },
  });
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE", "SECOND-DONE");
  if (decide) fixture.model.decide({ route: decide });
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await step.requested;
  await fixture.threadMessage({ ...reply, ts: REPLY_TS, threadTs: THREAD_TS });
  step.release();
  await fixture.drain();
  const marker = reply.text.replace(/^!! /, "");
  const prompts = fixture.model.agentPrompts().map(messageTexts);
  const events = await fixture.events(fixture.conversationId(THREAD_TS));
  return {
    requests: prompts.map((texts) => [
      texts.some((text) => text.includes("check the deploy")),
      texts.some((text) => text.includes(marker)),
    ]),
    starts: events.filter((event) => event.type === "turn_started").length,
    posts: fixture.slackPosts(THREAD_TS),
  };
}

describe.each(ENGINES)("`!!` replies on %s", { timeout: 60_000 }, (engine) => {
  describe("turn-lifecycle:slack-bang-bang-override", () => {
    it("gives the author's `!!` reply to the running Turn, with no decision", async () => {
      const { requests, starts, posts } = await replyWhileRunning(engine, {
        text: "!! BANG-STEER",
      });

      expect(starts).toBe(1);
      expect(requests).toEqual([
        [true, false],
        [true, true],
      ]);
      expect(posts).toEqual(["FIRST-DONE"]);
    });

    it("ends the running Turn for another person's `!!` reply and answers both in one Turn", async () => {
      const { requests, starts, posts } = await replyWhileRunning(
        engine,
        { text: "!! BANG-OTHER", user: OTHER_USER },
        "reply",
      );

      expect(starts).toBe(2);
      expect(requests).toEqual([
        [true, false],
        [true, true],
      ]);
      expect(posts).toEqual(["FIRST-DONE"]);
    });

    it("answers both messages on core where main's decision skips another person's `!!` reply", async () => {
      const { requests, starts, posts } = await replyWhileRunning(
        engine,
        { text: "!! BANG-OTHER", user: OTHER_USER },
        "stay_quiet",
      );

      const answers = engine === "core";
      expect(starts).toBe(answers ? 2 : 1);
      expect(requests).toEqual(
        answers
          ? [
              [true, false],
              [true, true],
            ]
          : [[true, false]],
      );
      expect(posts).toEqual(answers ? ["FIRST-DONE"] : []);
    });
  });
});
