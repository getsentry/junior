import { describe, expect, it } from "vitest";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";
import { messageTexts } from "../../fixtures/ai-gateway";
import {
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { queueSlackRateLimit } from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const REPLY = "The deploy looks fine.";

const personMessages = (events: ConversationEvent[]) =>
  events.filter(
    (event) => event.type === "message" && event.payload["role"] === "user",
  );

// A 1x1 PNG. The model gets an image's bytes, so a Turn that reads them
// from another store than the upload went to fails.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const completedTurns = (events: ConversationEvent[]) =>
  events.filter((event) => event.type === "turn_completed");

describe.each(ENGINES)("Intake on %s", { timeout: 30_000 }, (engine) => {
  describe("intake:slack-redelivery-dedupe", () => {
    // The input id is not visible, so the test shows what it keys on: one
    // Slack message ts is one input, whatever event type or retry brings it.
    it("takes a Slack message that arrives three times as one input", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      // Slack sends the mention as `app_mention` and as `message`.
      const mention = await fixture.mention({
        text: "check the deploy",
        ts: THREAD_TS,
      });
      // Slack retries the `app_mention` when the first ack is late.
      await fixture.retry(mention.event, mention.eventId);
      await fixture.drain();

      expect(
        personMessages(await fixture.events(fixture.conversationId(THREAD_TS))),
      ).toHaveLength(1);
      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:slack-mention-starts-turn", () => {
    it("runs a top-level mention as a Turn in its own thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(personMessages(events)).toHaveLength(1);
      expect(completedTurns(events)).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });

    it("runs a mention in a thread as a Turn of that thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);
      const mentionTs = "1712345.000200";

      await fixture.mention({
        text: "check the deploy",
        ts: mentionTs,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(personMessages(events)).toHaveLength(1);
      expect(completedTurns(events)).toHaveLength(1);
      expect(await fixture.events(fixture.conversationId(mentionTs))).toEqual(
        [],
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:slack-dm-starts-turn", () => {
    it("runs a direct message with no mention as a Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      await fixture.directMessage({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(
        fixture.conversationId(THREAD_TS, "dm"),
      );
      expect(personMessages(events)).toHaveLength(1);
      expect(completedTurns(events)).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:slack-reaction-events-ignored", () => {
    it("acks a reaction and starts no work", async () => {
      const fixture = await createEngineFixture({ engine });

      await fixture.slackEvent({
        type: "reaction_added",
        user: TEST_USER_ID,
        reaction: "eyes",
        item: {
          type: "message",
          channel: TEST_CHANNEL_ID,
          ts: fixture.slackTs(THREAD_TS),
        },
        event_ts: fixture.slackTs("1712345.000200"),
      });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(0);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
      expect(fixture.slackReactions(THREAD_TS)).toEqual([]);
      expect(await fixture.events(fixture.conversationId(THREAD_TS))).toEqual(
        [],
      );
    });
  });

  describe("intake:slack-receipt-reaction", () => {
    it("adds :eyes: to a mention by the time Slack gets its ack", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });

      expect(fixture.slackReactions(THREAD_TS)).toContain("eyes");
      await fixture.drain();
    });

    it("adds :eyes: to a direct message by the time Slack gets its ack", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      await fixture.directMessage({ text: "check the deploy", ts: THREAD_TS });

      expect(fixture.slackReactions(THREAD_TS)).toContain("eyes");
      await fixture.drain();
    });

    it("runs a mention whose receipt reaction is rate limited", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);
      queueSlackRateLimit("reactions.add");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:slack-receipt-reaction-once", () => {
    it("adds no receipt reaction for a Slack retry", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);
      const receipts = () =>
        fixture.slackReactions(THREAD_TS).filter((name) => name === "eyes");
      const mention = await fixture.mention({
        text: "check the deploy",
        ts: THREAD_TS,
      });
      await fixture.drain();
      const before = receipts().length;

      await fixture.retry(mention.event, mention.eventId);
      await fixture.drain();

      expect(receipts()).toHaveLength(before);
    });
  });

  describe("intake:web-uploads", () => {
    it("gives the model the bytes of an image that a web message uploaded", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      await fixture.webMessage({
        text: "what is in this picture?",
        files: [{ filename: "dot.png", contentType: "image/png", body: PNG }],
      });
      await fixture.drain();

      const [prompt] = fixture.model.agentPrompts();
      expect(prompt?.messages.at(-1)?.content).toContainEqual(
        expect.objectContaining({
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: PNG.toString("base64"),
          },
        }),
      );
    });
  });

  describe("intake:web-attachment-only-message", () => {
    it("runs a web message that has a file and no text", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      const conversationId = await fixture.webMessage({
        text: "",
        files: [
          { filename: "notes.txt", contentType: "text/plain", body: "ship it" },
        ],
      });
      await fixture.drain();

      const [prompt] = fixture.model.agentPrompts();
      expect(prompt && messageTexts(prompt).join("\n")).toContain(
        "filename: notes.txt",
      );
      expect(completedTurns(await fixture.events(conversationId))).toHaveLength(
        1,
      );
    });
  });
});
