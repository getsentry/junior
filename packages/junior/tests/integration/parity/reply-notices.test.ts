// What a dashboard reply does for its starter, on both Turn engines: one
// reply notice in their Inbox that holds the latest reply.
import webPush from "web-push";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inboxItemListSchema } from "@/inbox/schema";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const THREAD_TS = "1712345.000100";

/** The web viewer's open Inbox items. */
async function inbox(fixture: Fixture) {
  const response = await fixture.webRequest("/api/inbox-items", {
    method: "GET",
  });
  return inboxItemListSchema.parse(await response.json()).items;
}

describe.each(ENGINES)("Reply notices on %s", { timeout: 60_000 }, (engine) => {
  beforeEach(() => {
    // The reply notice task runs only when web push is configured.
    const keys = webPush.generateVAPIDKeys();
    vi.stubEnv("JUNIOR_WEB_PUSH_PUBLIC_KEY", keys.publicKey);
    vi.stubEnv("JUNIOR_WEB_PUSH_PRIVATE_KEY", keys.privateKey);
    vi.stubEnv("JUNIOR_WEB_PUSH_SUBJECT", "mailto:junior@example.com");
  });

  describe("product-features:inbox-dashboard-reply-notice", () => {
    it("gives the starter one reply notice that holds the latest reply", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy started.", "The deploy finished.");
      const threadId = await fixture.webMessage({
        text: "check the deploy",
      });
      await fixture.drain();
      await fixture.webMessage({ text: "and now?", conversationId: threadId });
      await fixture.drain();

      expect(await inbox(fixture)).toEqual([
        expect.objectContaining({
          assignees: [expect.objectContaining({ email: "alice@example.com" })],
          body: "The deploy finished.",
          kind: "notice",
          status: "open",
          subject: { id: threadId, kind: "reply" },
        }),
      ]);
    });

    it("adds no reply notice for a dashboard reply in a Slack thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Deploy is green.", "The canary is green.");
      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.conversationId(THREAD_TS);
      await fixture.webJoin(threadId);
      await fixture.webMessage({
        text: "and the canary?",
        conversationId: threadId,
      });
      await fixture.drain();

      expect(await inbox(fixture)).toEqual([]);
    });
  });
});
