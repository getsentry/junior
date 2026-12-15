import { http, HttpResponse } from "msw";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { messageTexts } from "../../fixtures/ai-gateway";
import { describe, expect, it, vi } from "vitest";
import { acceptedThreadMessageSchema } from "@/threads/schema/create";
import {
  isThreadDeliveryPaused,
  pauseThreadDelivery,
} from "@/threads/delivery-pause";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  queueSlackApiError,
  queueSlackRateLimit,
  type SlackApiMethod,
} from "../../msw/handlers/slack-api";
import { heldReply } from "../../fixtures/ai-gateway";
import { mswServer } from "../../msw/server";
import { useAppContext } from "../../fixtures/app-context";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { failFirstEventInsert } from "../../fixtures/event-insert-fault";
import { useLogRecords } from "../../fixtures/logging";
import {
  createEngineFixture,
  ENGINES,
  type ThreadEvent,
} from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { rateLimitSlackPosts } from "../../fixtures/slack-post-faults";
import {
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { ASSISTANT_THREAD_TITLE_TOPIC } from "@/turn-steps/assistant-thread-title-topic";

const testApp = useAppContext();
const records = useLogRecords();

const THREAD_TS = "1712345.000300";
const MENTION_TS = "1712345.000400";
const LATER_TS = "1712345.000500";
// Past main's work lease, and past core's lease and the sweep's stall time.
const WORKER_LEASE_GONE_SECONDS = 601;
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

  describe("delivery:detach-suppresses-event-replies", () => {
    it("keeps a timer Event's reply in the transcript of a detached Conversation", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("I'll check the deploy in an hour.");
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.conversationId(THREAD_TS);
      await pauseThreadDelivery(testApp(), threadId);

      fixture.model.reply("The deploy finished.");
      await fixture.timerFires({
        conversationId: threadId,
        intent: "Check the deploy.",
      });
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "I'll check the deploy in an hour.",
      ]);
      const replies = (await fixture.events(threadId)).flatMap((event) =>
        event.type === "message" && event.payload["role"] === "assistant"
          ? [event.payload["text"]]
          : [],
      );
      expect(replies).toEqual([
        "I'll check the deploy in an hour.",
        "The deploy finished.",
      ]);
    });
  });

  describe("delivery:detach-update-thread-tool", () => {
    it("detaches a Slack thread when the person asks, and a web conversation gets a tool error", async () => {
      const fixture = await createEngineFixture({ engine });
      const detach = {
        text: "",
        toolCalls: [
          {
            name: "executeTool",
            arguments: {
              tool_name: "updateThread",
              arguments: { delivery_paused: true },
            },
          },
        ],
      };
      fixture.model.reply(detach, "Detached.");
      await fixture.mention({ text: "detach this from slack", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.conversationId(THREAD_TS);

      fixture.model.reply("The deploy finished.");
      await fixture.timerFires({
        conversationId: threadId,
        intent: "Check the deploy.",
      });
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const posts = fixture.slackPosts(THREAD_TS);
      expect(posts).toHaveLength(2);
      expect(posts[0]).toContain("detached this conversation from Slack");
      // The person's own Turn still replies in the thread.
      expect(posts[1]).toBe("Detached.");
      await expect(isThreadDeliveryPaused(testApp(), threadId)).resolves.toBe(
        true,
      );

      fixture.model.reply(detach, "Done.");
      await fixture.webMessage({ text: "detach this from slack" });
      await fixture.drain();
      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages),
      ).toContain("Only a conversation with a Slack thread can detach.");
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

    it("posts the reply while a slow title is still on its way", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("First.");
      let titleAsked!: () => void;
      const asked = new Promise<void>((resolve) => (titleAsked = resolve));
      let releaseTitle!: () => void;
      const released = new Promise<void>((resolve) => (releaseTitle = resolve));
      mswServer.use(
        http.post(
          "https://slack.com/api/assistant.threads.setTitle",
          async () => {
            titleAsked();
            await released;
            return HttpResponse.json({ ok: true });
          },
        ),
      );
      await fixture.directMessage({
        text: "is the deploy done?",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      try {
        await asked;
        // Main does not wait for it (chat/providers/slack/turn.ts:1036).
        await vi.waitFor(() =>
          expect(fixture.slackPosts(THREAD_TS)).toEqual(["First."]),
        );
      } finally {
        releaseTitle();
      }
      await fixture.drain();
    });
    it("posts the reply once when the title cannot be set", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("First.");
      // Injected faults: core's queue refuses every title send, and Slack
      // refuses main's title.
      mswServer.use(
        http.post(
          new RegExp(`/api/v3/topic/${ASSISTANT_THREAD_TITLE_TOPIC}$`),
          () => new HttpResponse(null, { status: 400 }),
        ),
        http.post("https://slack.com/api/assistant.threads.setTitle", () =>
          HttpResponse.json({ ok: false, error: "internal_error" }),
        ),
      );

      await fixture.directMessage({
        text: "is the deploy done?",
        ts: MENTION_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["First."]);
    });
  });

  describe("delivery:web-turn-reply-transcript-only", () => {
    it("stores a web Turn's reply in the transcript, with the API's message id", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("WEB-REPLY");
      const response = await fixture.dashboardRequest(
        "alice@example.com",
        "/api/threads",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idempotencyKey: "web-1", message: "Hi." }),
        },
      );
      const accepted = acceptedThreadMessageSchema.parse(await response.json());
      await fixture.drain();

      const messages = (await fixture.events(accepted.threadId))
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

  describe("delivery:failure-notice-runtime-failure", () => {
    it("posts one failure notice and fails the Turn when the run throws before the model", async () => {
      const fixture = await createEngineFixture({
        engine,
        plugins: [brokenToolsPlugin()],
      });
      fixture.model.reply("The deploy finished.");
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      const failed = events.filter((event) => event.type === "turn_failed");
      expect(failed).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            failureCode: "agent_run_failed",
            eventId: expect.any(String),
          }),
        }),
      ]);
      expect(fixture.model.agentPrompts()).toEqual([]);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        expect.stringMatching(/^I ran into an internal error.*Reference/s),
      ]);
      // Each retry runs at once, as on main, so the notice does not wait
      // for a visibility timeout per try.
      expect(fixture.wakesRetriedByQueue()).toBe(0);
    });
  });

  describe("delivery:failure-after-delivery-no-second-reply", () => {
    it("posts a reply once when the write after its post fails", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy finished.");
      await failFirstEventInsert(
        testApp().sql,
        `new.type = 'message' and new.payload->>'role' = 'assistant'`,
      );

      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
      expect(fixture.slackReactions(THREAD_TS)).toContain("white_check_mark");
      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(
        assistantMessages(events).map((event) => event.payload["text"]),
      ).toEqual(["The deploy finished."]);
      expect(events.map((event) => event.type)).toContain("turn_completed");
    });
  });

  describe("delivery:failure-notice-mailbox-turn-silent", () => {
    it("posts and stores no failure notice for a timer Event whose run throws on each try", async () => {
      const tools = { failures: 0 };
      const fixture = await createEngineFixture({
        engine,
        plugins: [brokenToolsPlugin(tools)],
      });
      fixture.model.reply("I'll check the deploy in an hour.");
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();
      tools.failures = Infinity;

      fixture.model.reply("The deploy finished.");
      const threadId = fixture.conversationId(THREAD_TS);
      await fixture.timerFires({
        conversationId: threadId,
        intent: "Check the deploy.",
      });
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "I'll check the deploy in an hour.",
      ]);
      const events = await fixture.events(threadId);
      expect(
        assistantMessages(events).map((event) => event.payload["text"]),
      ).toEqual(["I'll check the deploy in an hour."]);
      expect(events.filter((event) => event.type === "turn_failed")).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ failureCode: "agent_run_failed" }),
        }),
      ]);
    });

    it("stores no failure notice for a web message whose run throws on each try", async () => {
      const fixture = await createEngineFixture({
        engine,
        plugins: [brokenToolsPlugin()],
      });
      fixture.model.reply("The deploy finished.");

      const threadId = await fixture.webMessage({
        text: "is the deploy done?",
      });
      await fixture.drain();

      const events = await fixture.events(threadId);
      expect(assistantMessages(events)).toEqual([]);
      expect(events.filter((event) => event.type === "turn_failed")).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ failureCode: "agent_run_failed" }),
        }),
      ]);
    });
  });

  describe("delivery:failure-notice-empty-reply", () => {
    // The emulator sends no reply without an event, so a space stands for
    // an empty reply.
    it("names the provider in the failure notice of a model reply with no text", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(" ");
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        expect.stringMatching(
          /^Anthropic \(.+\) returned an invalid response\. This is an upstream provider problem, not something you did\. Please try again shortly\. Reference: `event_id=[a-f0-9]{32}`\.$/,
        ),
      ]);
    });
  });

  describe("delivery:failure-notice-final-attempt-only", () => {
    it("posts no failure notice for a run that fails and then succeeds on a retry", async () => {
      const tools = { failures: 2 };
      const fixture = await createEngineFixture({
        engine,
        plugins: [brokenToolsPlugin(tools)],
      });
      fixture.model.reply("The deploy finished.");
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(events.filter((event) => event.type === "turn_failed")).toEqual(
        [],
      );
      expect(tools.failures).toBe(0);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
    });
  });

  describe("turn-lifecycle:new-input-supersedes-open-turn", () => {
    // Main's next Turn reads the failed Turn's message from the thread, as
    // not answered. Core's Turn failed before it saved a model request, so
    // only the thread's Messages hold the input. Neither shows the failure
    // notice: main's Slack fallback post does not store it.
    describe("model-prompt:failed-turn-input-kept", () => {
      it("answers a new message in its own Turn after a run that failed before the model, and shows it the failed message", async () => {
        const tools = { failures: Infinity };
        const fixture = await createEngineFixture({
          engine,
          plugins: [brokenToolsPlugin(tools)],
        });
        fixture.model.reply("The deploy finished.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();
        tools.failures = 0;
        await fixture.mention({
          text: "and now?",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(1);
        expect(
          messageTexts(prompts[0]!).filter((text) =>
            text.includes("is the deploy done?"),
          ),
        ).toEqual([
          expect.stringContaining(
            "is the deploy done? (assistant skipped: reply failed; explicit mention)",
          ),
        ]);
        expect(
          messageTexts(prompts[0]!).filter((text) =>
            text.includes("I ran into an internal error"),
          ),
        ).toEqual([]);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([
          expect.stringMatching(/^I ran into an internal error/),
          "The deploy finished.",
        ]);
      });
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
      expect(
        records.filter(
          (record) => record.eventName === "slack.thread.post.failed",
        ),
      ).toEqual([
        expect.objectContaining({
          attributes: expect.objectContaining({
            "app.slack.reply_stage": "thread_reply",
            "app.slack.error_code": "read_only_channel",
          }),
        }),
      ]);
    });
  });

  describe("delivery:reply-lost-end-message-swept", () => {
    it("posts a reply whose send was lost once, after the heartbeat", async () => {
      const fixture = await createEngineFixture({ engine });
      // Main runs the Turn again from its last save.
      fixture.model.reply("DEPLOY-DONE", "DEPLOY-DONE");
      fixture.loseNextReplySend("DEPLOY-DONE");
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS)).toEqual([]);

      await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
      await fixture.heartbeat();
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["DEPLOY-DONE"]);
    });
  });

  describe("delivery:slack-reply-retry-exhausted", () => {
    it("gives up a reply that Slack keeps rate-limiting, and posts the next reply", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.replyIn("and the canary?", "SECOND-ANSWER");
      fixture.model.replyIn(
        "is the deploy done?",
        ...Array(4).fill("FIRST-ANSWER"),
      );
      const limit = rateLimitSlackPosts("FIRST-ANSWER");
      await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "and the canary?",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(limit.tries()).toBeGreaterThan(1);
      // Slack took no post of the first reply. The failure notice and the
      // next reply post in order.
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        expect.stringMatching(/^I ran into an internal error/),
        "SECOND-ANSWER",
      ]);
      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(
        events
          .map((event) => event.type)
          .filter(
            (type) => type === "turn_failed" || type === "turn_completed",
          ),
      ).toEqual(["turn_failed", "turn_completed"]);
    });
  });
});

const MODEL_DOWN = { text: "", error: { status: 400, message: "Bad request" } };

const assistantMessages = (events: ThreadEvent[]) =>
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

// A plugin whose tools hook throws `failures` times, so each of those runs
// fails before the model.
function brokenToolsPlugin(state = { failures: Infinity }) {
  return defineJuniorPlugin({
    manifest: {
      name: "broken",
      displayName: "Broken",
      description: "Fails to list its tools",
    },
    hooks: {
      tools: () => {
        if (state.failures > 0) {
          state.failures -= 1;
          throw new Error("broken tools hook");
        }
        return {};
      },
    },
  });
}
