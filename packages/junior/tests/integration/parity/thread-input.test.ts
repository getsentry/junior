// The Messages that a Slack Turn saves for main's readers: the seed of a
// thread that has none, a person's message text, and the Message window.
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const MENTION_TS = "1712345.000200";
const REPLY_TS = "1712345.000300";
const APP_ALERT = "Deploy failed: OOM on pod-42. Service: checkout.";
// A thread over the trim trigger of this context window, which is 90% of it.
const CONTEXT_WINDOW = 40_000;
const CHATTER_COUNT = 60;
const CHATTER_CHARS = 2_500;

const messageTextsOf = (events: ConversationEvent[]) =>
  events
    .filter((event) => event.type === "message")
    .map((event) => String(event.payload["text"]));

describe.each(ENGINES)("thread input on %s", { timeout: 60_000 }, (engine) => {
  describe("delivery:reader-thread-seed-recent-messages", () => {
    it("seeds the thread from its newest messages when the first read fails", async () => {
      const fixture = await createEngineFixture({ engine });
      let reads = 0;
      mswServer.use(
        http.post("https://slack.com/api/conversations.replies", () => {
          reads += 1;
          // Injected fault: Slack fails the first read. Later reads fall
          // through to the fixture's thread history.
          return reads === 1
            ? HttpResponse.json({ ok: false, error: "internal_error" })
            : undefined;
        }),
      );
      fixture.model.reply("It names checkout.");

      fixture.appMessage({ text: APP_ALERT, ts: THREAD_TS });
      await fixture.mention({
        text: "Which service does this alert name?",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(
        messageTexts(fixture.model.agentPrompts()[0]!).join("\n"),
      ).toContain(APP_ALERT);
      expect(
        messageTextsOf(await fixture.events(fixture.conversationId(THREAD_TS))),
      ).toEqual([
        `[attachment] ${APP_ALERT}`,
        "Which service does this alert name?",
        "It names checkout.",
      ]);
    });
  });

  describe("delivery:reader-person-message-text", () => {
    it("saves a message with no text as a placeholder, and normalizes line ends", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("First.", "Second.");

      await fixture.mention({ text: "", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "line one\r\nline two  ",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      await fixture.threadMessage({
        text: "",
        ts: REPLY_TS,
        threadTs: THREAD_TS,
        files: [
          {
            id: "F1",
            name: "notes.txt",
            mimetype: "text/plain",
            url_private: "https://files.slack.com/notes.txt",
          },
        ],
      });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["First.", "Second."]);
      expect(
        messageTextsOf(await fixture.events(fixture.conversationId(THREAD_TS))),
      ).toEqual([
        "[non-text message]",
        "First.",
        "line one\nline two",
        "Second.",
        "[non-text message]",
      ]);
    });
  });

  describe("delivery:reader-thread-message-window", () => {
    it("trims a large seeded thread's oldest Messages from the window", async () => {
      vi.stubEnv("AI_MODEL_CONTEXT_WINDOW_TOKENS", String(CONTEXT_WINDOW));
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Done.");

      fixture.appMessage({ text: APP_ALERT, ts: THREAD_TS });
      for (let index = 0; index < CHATTER_COUNT; index++) {
        await fixture.threadMessage({
          text: `chatter-${index} ${"x".repeat(CHATTER_CHARS)}`,
          ts: `1712345.0001${String(index).padStart(2, "0")}1`,
          threadTs: THREAD_TS,
        });
      }
      await fixture.mention({
        text: "Summarize this thread.",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      const texts = messageTextsOf(events).map((text) => text.split(" ")[0]);
      // The seed saves before the input, so the window keeps the input.
      expect(texts.at(0)).toBe("[attachment]");
      expect(texts.slice(-2)).toEqual(["Summarize", "Done."]);
      expect(
        events
          .filter((event) => event.type === "messages_summarized")
          .map((event) => event.payload),
      ).toEqual([{ compactions: [], historyFromSeq: 16 }]);
    });
  });
});
