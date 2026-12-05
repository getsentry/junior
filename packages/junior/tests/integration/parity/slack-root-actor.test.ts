// The root Actor of a Slack Conversation on each engine: the person whose
// mention started it, as the dashboard shows it.
import { describe, expect, it } from "vitest";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const STARTER = {
  email: "testuser@example.com",
  fullName: "Test User",
  slackUserId: "U0TEST",
  slackUserName: "testuser",
};

describe.each(ENGINES)(
  "Slack root Actor on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:slack-root-actor", () => {
      it("keeps the person who started the thread, also after a dashboard message", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("One.", "Two.");
        await fixture.mention({ text: "hi", ts: THREAD_TS });
        await fixture.drain();
        const conversationId = fixture.conversationId(THREAD_TS);
        const path = `/api/conversations/${encodeURIComponent(conversationId)}`;
        const starter = async () =>
          (
            (await (
              await fixture.webRequest(path, { method: "GET" })
            ).json()) as {
              actorIdentity?: unknown;
            }
          ).actorIdentity;
        const afterMention = await starter();
        await fixture.webJoin(conversationId);
        await fixture.webMessage({
          text: "from the dashboard",
          conversationId,
        });
        await fixture.drain();

        expect(afterMention).toEqual(STARTER);
        expect(await starter()).toEqual(STARTER);
      });
    });
  },
);
