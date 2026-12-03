import { describe, expect, it, vi } from "vitest";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import { queueSlackRateLimit } from "../../msw/handlers/slack-api";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";

const THREAD_TS = "1712345.000300";
const MENTION_TS = "1712345.000400";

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
      await fixture.advanceTime(EVENT_WAIT_MS / 1000);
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
});
