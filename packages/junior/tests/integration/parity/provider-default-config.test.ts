// An explicit request that sets a provider default, on each engine: Junior
// sets it and answers with a fixed reply before any agent Turn, titles the
// thread, and a later Turn in the thread sees both Messages.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const REQUEST = "set the default repo to getsentry/junior";
const ANSWER = "Default GitHub repo set to `getsentry/junior`.";

describe.each(ENGINES)(
  "provider default on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("delivery:provider-default-config-reply", () => {
      it("answers with no agent Turn, and a later Turn sees the request and the answer", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Done.");

        await fixture.mention({ text: REQUEST, ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.model.agentPrompts()).toHaveLength(0);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER]);
        // As after a Turn, the thread gets its title from the request.
        const conversationId = fixture.conversationId(THREAD_TS);
        await expect(
          fixture.conversationMetadata(conversationId),
        ).resolves.toMatchObject({ title: expect.any(String) });

        await fixture.mention({
          text: "Thanks. What did I set?",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(1);
        const text = messageTexts(prompts[0]!).join("\n");
        // The thread context shows the request and the answer once each.
        expect(text.split(REQUEST).length - 1).toBe(1);
        expect(text.split("Default GitHub repo set to").length - 1).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER, "Done."]);
      });
    });
  },
);
