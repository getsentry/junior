import { describe, expect, it } from "vitest";
import { createEngineFixture } from "../fixtures/engine";

const THREAD_TS = "1712345.000100";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function inputReplied(fixture: Fixture, threadId: string) {
  const events = await fixture.events(threadId);
  expect(events.map((event) => event.type)).not.toContain("message_handled");
  const messages = await fixture.threadMessages(threadId);
  return messages
    .filter((message) => message.role === "user")
    .map((message) => message.meta?.replied);
}

describe("Answered inputs", { timeout: 60_000 }, () => {
  describe("turn-lifecycle:answered-inputs", () => {
    it("shows the input answered after the Turn replies", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply({ text: "noted" });

      await fixture.mention({ text: "Reply with: noted", ts: THREAD_TS });
      await fixture.drain();

      expect(await inputReplied(fixture, fixture.threadId(THREAD_TS))).toEqual([
        true,
      ]);
    });

    it("shows the input answered when the Turn ends without a reply", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "noReply", arguments: {} }] },
        { text: "" },
      );

      await fixture.mention({ text: "Do not reply.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
      expect(await inputReplied(fixture, fixture.threadId(THREAD_TS))).toEqual([
        true,
      ]);
    });

    it("shows the input answered when the Turn fails with a notice", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply({
        text: "",
        error: { status: 400, message: "MODEL-REFUSED" },
      });

      await fixture.mention({ text: "Hi.", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        expect.stringMatching(/rejected this request as invalid/),
      ]);
      expect(await inputReplied(fixture, fixture.threadId(THREAD_TS))).toEqual([
        true,
      ]);
    });

    it("clears a web message's skipped marker once its Turn completes", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply({ text: "hello" });

      const threadId = await fixture.webMessage({ text: "Say hello." });
      await fixture.drain();

      expect(await inputReplied(fixture, threadId)).toEqual([true]);
    });
  });
});
