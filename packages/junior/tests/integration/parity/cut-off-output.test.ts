// Final text that the output token limit cut off: a failure, not a reply,
// in a person's Turn and in a child agent's Turn.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  SPARE_STEPS,
  calls,
  delegate,
  startAgent,
} from "../../fixtures/agent-teams";
import { messageTexts } from "../../fixtures/ai-gateway";
import { coreGap, createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const CUT_OFF = "Draft summary for the";

describe.each(ENGINES)(
  "cut-off final text on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("model-prompt:cut-off-output-not-delivered", () => {
      it("fails the Turn and posts none of the cut-off text", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({ text: CUT_OFF, cutOff: true });

        await fixture.mention({ text: "summarize the deploy", ts: THREAD_TS });
        await fixture.drain();

        const posts = fixture.slackPosts(THREAD_TS);
        expect(posts).toHaveLength(1);
        expect(posts[0]).not.toContain(CUT_OFF);
        expect(fixture.model.agentRequests()).toBe(1);
      });

      it(
        "tells a child's parent that the final text was cut off",
        coreGap(engine),
        async () => {
          const { fixture, run } = await delegate(
            engine,
            calls(startAgent({ task: "TASK-CUT-OFF.", name: "drafter" })),
          );
          fixture.model.replyIn(
            "TASK-CUT-OFF",
            { text: CUT_OFF, cutOff: true },
            ...SPARE_STEPS,
          );

          await run();
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();

          const results = fixture.model
            .agentPrompts()
            .flatMap(messageTexts)
            .flatMap(
              (text) =>
                text.match(/<agent-result [^>]*>[^]*?<\/agent-result>/g) ?? [],
            );
          expect(results[0]).toMatch(
            /^<agent-result [^>]*name="drafter" [^>]*status="failed"[^>]*>[^]*The final text was cut off at the model's output length limit\.[^]*<\/agent-result>$/,
          );
        },
      );
    });
  },
);
