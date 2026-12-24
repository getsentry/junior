import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { failFirstEventInsert } from "../fixtures/event-insert-fault";
import { createEngineFixture, type ThreadEvent } from "../fixtures/engine";
import { mswServer } from "../msw/server";

const THREAD_TS = "1712345.000100";
const MENTION_TS = "1712345.000200";
const REPLY_TS = "1712345.000300";
const APP_ALERT = "Deploy failed: OOM on pod-42. Service: checkout.";
const CONTEXT_WINDOW = 40_000;
const CHATTER_COUNT = 60;
const CHATTER_CHARS = 2_500;

const testApp = useAppContext();

const messageTextsOf = (events: ThreadEvent[]) =>
  events
    .filter((event) => event.type === "message")
    .map((event) => String(event.payload["text"]));

describe("thread input", { timeout: 60_000 }, () => {
  describe("delivery:reader-thread-seed-recent-messages", () => {
    it("seeds the thread from its newest messages when the first read fails", async () => {
      const fixture = await createEngineFixture();
      let reads = 0;
      mswServer.use(
        http.post("https://slack.com/api/conversations.replies", () => {
          reads += 1;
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
        messageTextsOf(await fixture.events(fixture.threadId(THREAD_TS))),
      ).toEqual([
        `[attachment] ${APP_ALERT}`,
        "Which service does this alert name?",
        "It names checkout.",
      ]);
    });

    it("keeps an earlier message that has only a file, and skips one with no content", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("Looking.");

      await fixture.threadMessage({
        text: "",
        ts: THREAD_TS,
        threadTs: THREAD_TS,
        files: [
          {
            id: "F1",
            name: "notes.txt",
            mimetype: "text/plain",
            url_private: "https://files.slack.com/files-pri/T1-F1/notes.txt",
          },
        ],
      });
      await fixture.threadMessage({
        text: "",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await fixture.mention({
        text: "Can you read this?",
        ts: REPLY_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const events = await fixture.events(fixture.threadId(THREAD_TS));
      expect(messageTextsOf(events)).toEqual([
        "[non-text message]",
        "Can you read this?",
        "Looking.",
      ]);
      expect(
        events.find((event) => event.type === "message")?.payload["meta"],
      ).toMatchObject({ slackFileIds: ["F1"] });
      expect(
        messageTexts(fixture.model.agentPrompts()[0]!).join("\n"),
      ).toContain("[non-text message]");
    });
  });

  describe("delivery:reader-person-message-text", () => {
    it("saves a message with no text as a placeholder, and normalizes line ends", async () => {
      const fixture = await createEngineFixture();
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
        messageTextsOf(await fixture.events(fixture.threadId(THREAD_TS))),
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
    async function summarizeLargeThread(beforeMention?: () => Promise<void>) {
      vi.stubEnv("AI_MODEL_CONTEXT_WINDOW_TOKENS", String(CONTEXT_WINDOW));
      vi.stubEnv("JUNIOR_IDLE_COMPACTION_ENABLED", "false");
      const fixture = await createEngineFixture();
      fixture.model.reply("Done.");

      fixture.appMessage({ text: APP_ALERT, ts: THREAD_TS });
      for (let index = 0; index < CHATTER_COUNT; index++) {
        await fixture.threadMessage({
          text: `chatter-${index} ${"x".repeat(CHATTER_CHARS)}`,
          ts: `1712345.0001${String(index).padStart(2, "0")}1`,
          threadTs: THREAD_TS,
        });
      }
      await beforeMention?.();
      await fixture.mention({
        text: "Summarize this thread.",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      return {
        fixture,
        events: await fixture.events(fixture.threadId(THREAD_TS)),
      };
    }

    const expectTrimmedWindow = (events: ThreadEvent[]) => {
      const texts = messageTextsOf(events).map((text) => text.split(" ")[0]);
      expect(texts.at(0)).toBe("[attachment]");
      expect(texts.slice(-2)).toEqual(["Summarize", "Done."]);
      expect(
        events
          .filter((event) => event.type === "messages_summarized")
          .map((event) => event.payload),
      ).toEqual([{ compactions: [], historyFromSeq: 16 }]);
    };

    it("trims a large seeded thread's oldest Messages from the window", async () => {
      const { events } = await summarizeLargeThread();

      expectTrimmedWindow(events);
    });

    it("trims the window on the retry when the worker dies after the take and before the trim", async () => {
      const { fixture, events } = await summarizeLargeThread(() =>
        failFirstEventInsert(testApp().sql, "new.type = 'messages_summarized'"),
      );

      expectTrimmedWindow(events);
      expect(fixture.model.agentRequests()).toBe(1);
    });
  });
});
