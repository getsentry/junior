import { describe, expect, it, vi } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema/conversation-create";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  queueSlackApiError,
  queueSlackRateLimit,
  type SlackApiMethod,
} from "../../msw/handlers/slack-api";
import { heldReply } from "../../fixtures/ai-gateway";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";

const THREAD_TS = "1712345.000300";
const MENTION_TS = "1712345.000400";
const LATER_TS = "1712345.000500";
const CHANNEL_TS = "1712345.000600";

describe.each(ENGINES)("Delivery on %s", { timeout: 60_000 }, (engine) => {
  describe("delivery:event-turn-reply-to-location", () => {
    it("posts a timer Event's reply in the Conversation's Slack thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("I'll check the deploy in an hour.");
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();

      fixture.model.reply("The deploy finished.");
      await fixture.timerFires({
        conversationId: fixture.conversationId(THREAD_TS),
        intent: "Check the deploy.",
      });
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "I'll check the deploy in an hour.",
        "The deploy finished.",
      ]);
    });
  });

  describe("delivery:slack-reply-retryable-failure-retried", () => {
    it("posts a reply after Slack rate-limits its first try", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");
      queueSlackRateLimit("chat.postMessage", 1);
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      // The rate-limited try, then the post that worked.
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "The deploy finished.",
        "The deploy finished.",
      ]);
    });
  });

  describe("delivery:auth-pause-thread-notice", () => {
    it("tells the thread that the Turn waits for the person's sign-in", async () => {
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
      const fixture = await createEngineFixture({
        engine,
        plugins: [evalOAuthPlugin],
      });
      fixture.model.reply({
        text: "",
        toolCalls: [{ name: "evalOauth_issues", arguments: {} }],
      });
      await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
      await fixture.drain();

      expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        `<@${TEST_USER_ID}> I need access to your Eval OAuth account to continue. I sent you a private link.\n\n*Why:* List my issues.`,
      ]);
    });
  });

  describe("delivery:slack-reply-in-request-thread", () => {
    it("replies to a top-level mention in the mention's own thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");

      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackMessages()).toEqual([
        { channel: TEST_CHANNEL_ID, text: "The deploy finished." },
      ]);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
    });

    it("replies to a mention in a thread in that thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");

      await fixture.mention({
        text: "is the deploy done?",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
      expect(fixture.slackPosts(MENTION_TS)).toEqual([]);
    });
  });

  describe("delivery:slack-reply-dm-top-level", () => {
    it("replies to a top-level DM in the DM, with no status and no thread title", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");

      await fixture.directMessage({
        text: "is the deploy done?",
        ts: THREAD_TS,
      });
      await fixture.drain();

      expect(fixture.slackMessages()).toEqual([
        { channel: TEST_DM_CHANNEL_ID, text: "The deploy finished." },
      ]);
      expect(
        slackApiOutbox
          .calls("assistant.threads.setStatus")
          .filter((call) => call.params["status"] !== ""),
      ).toEqual([]);
      expect(slackApiOutbox.calls("assistant.threads.setTitle")).toEqual([]);
    });
  });

  describe("delivery:slack-assistant-thread-title", () => {
    it("gives an assistant thread the Conversation title once, and a channel thread none", async () => {
      const fixture = await createEngineFixture({ engine });
      const first = heldReply("First.");
      fixture.model.reply(first, "Second.", "Third.");
      const titles = () => slackApiOutbox.calls("assistant.threads.setTitle");

      await fixture.directMessage({
        text: "is the deploy done?",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await first.requested;
      // As main, the title comes while the first Turn runs, before its reply.
      await vi.waitFor(() => expect(titles()).toHaveLength(1));
      expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
      first.release();
      await fixture.drain();
      await fixture.directMessage({
        text: "and the rollback?",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      await fixture.mention({ text: "is the deploy done?", ts: CHANNEL_TS });
      await fixture.drain();

      expect(titles().map((call) => call.params)).toEqual([
        expect.objectContaining({
          channel_id: TEST_DM_CHANNEL_ID,
          thread_ts: fixture.slackTs(THREAD_TS),
          title: expect.any(String),
        }),
      ]);
    });
  });

  describe("delivery:web-turn-reply-transcript-only", () => {
    it("stores a web Turn's reply in the transcript, with the API's message id", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("WEB-REPLY");
      const response = await fixture.dashboardRequest(
        "alice@example.com",
        "/api/conversations",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idempotencyKey: "web-1", message: "Hi." }),
        },
      );
      const accepted = acceptedConversationMessageSchema.parse(
        await response.json(),
      );
      await fixture.drain();

      const messages = (await fixture.events(accepted.conversationId))
        .filter(({ type }) => type === "message")
        .map(({ payload }) => ({
          messageId: payload["messageId"],
          role: payload["role"],
          source: (payload["meta"] as { source?: unknown } | undefined)?.source,
        }));
      expect(messages).toEqual([
        { messageId: accepted.messageId, role: "user", source: "web" },
        { messageId: expect.any(String), role: "assistant", source: "web" },
      ]);
      expect(fixture.slackMessages()).toEqual([]);
    });
  });

  describe("delivery:reply-tool-call-text-internal", () => {
    it("posts only the tool-free message, not the text beside a tool call", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        {
          text: "Let me check the time first.",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        },
        "The deploy finished.",
      );

      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(2);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
    });
  });
  describe("delivery:slack-assistant-status", () => {
    it("shows a status while a mention's Turn works and clears it after the reply", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "systemTime", arguments: {} }] },
        "The deploy finished.",
      );

      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      const statuses = threadStatuses(fixture.slackTs(THREAD_TS));
      expect(statuses[0]?.params["status"]).not.toBe("");
      expect(statuses.at(-1)?.params["status"]).toBe("");
      expect(lastCallIndex("chat.postMessage")).toBeLessThan(
        lastCallIndex("assistant.threads.setStatus"),
      );
    });

    it("clears the status after the failure reply", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MODEL_DOWN);

      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      const statuses = threadStatuses(fixture.slackTs(THREAD_TS));
      expect(statuses[0]?.params["status"]).not.toBe("");
      expect(statuses.at(-1)?.params["status"]).toBe("");
      expect(fixture.slackPosts(THREAD_TS)).toHaveLength(1);
      expect(lastCallIndex("chat.postMessage")).toBeLessThan(
        lastCallIndex("assistant.threads.setStatus"),
      );
    });
  });

  describe("delivery:failure-delivery-rejected-fails-turn", () => {
    it("fails the Turn and posts a failure notice when Slack rejects the reply", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");
      queueSlackApiError("chat.postMessage", { error: "channel_not_found" });
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(events.map((event) => event.type)).toContain("turn_failed");
      expect(events.map((event) => event.type)).not.toContain("turn_completed");
      expect(assistantMessages(events)).toEqual([]);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "The deploy finished.",
        expect.stringContaining("I ran into an internal error"),
      ]);
    });
  });

  describe("delivery:failure-read-only-channel-silent", () => {
    it("posts no failure reply when the channel is read-only", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");
      queueSlackApiError("chat.postMessage", {
        error: "restricted_action_read_only_channel",
      });
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(assistantMessages(events)).toEqual([]);
      // Only the rejected reply.
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
    });
  });
});

const MODEL_DOWN = { text: "", error: { status: 400, message: "Bad request" } };

const assistantMessages = (events: ConversationEvent[]) =>
  events.filter(
    (event) =>
      event.type === "message" && event.payload["role"] === "assistant",
  );

const threadStatuses = (threadTs: string) =>
  slackApiOutbox
    .calls("assistant.threads.setStatus")
    .filter((call) => call.params["thread_ts"] === threadTs);

// The index of the last call of `method`, among all Slack calls in order.
function lastCallIndex(method: SlackApiMethod): number {
  const calls = slackApiOutbox.calls();
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    if (calls[index]?.method === method) return index;
  }
  return -1;
}
