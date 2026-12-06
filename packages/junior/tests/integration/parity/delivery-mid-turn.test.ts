// When a Turn's tool-free message reaches Slack: main posts it as soon as the
// model sends it, before the Turn's next model request ends.
import { describe, expect, it } from "vitest";
import { heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { coreGap } from "../../fixtures/engine-cases";

const THREAD_TS = "1712345.002100";
const STEER_TS = "1712345.002200";

describe.each(ENGINES)(
  "mid-Turn delivery on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("delivery:reply-each-tool-free-message-delivered-mid-turn", () => {
      it(
        "posts a tool-free message before the Turn's next model request ends",
        coreGap(engine),
        async () => {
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

          const events = await fixture.events(
            fixture.conversationId(THREAD_TS),
          );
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
        },
      );
    });
  },
);
