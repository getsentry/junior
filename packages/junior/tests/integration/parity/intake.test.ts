import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { CLAIM_MS } from "@/chat/events/timer-index";
import { SLACK_STOP_ACK } from "@/chat/ingress/slack-stop";
import { callEach, toolResults } from "../../fixtures/agent-teams";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
  type Engine,
} from "../../fixtures/engine";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import {
  conversationsInfoOk,
  usersInfoOk,
} from "../../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { mswServer } from "../../msw/server";
import {
  queueSlackApiResponse,
  queueSlackRateLimit,
} from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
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

// As the Turn context escapes it.
const MEMORY_WRITE_REFUSAL =
  "memory_createMemory is disabled in this Turn. Only a person's message in a public Conversation can write memory.";
// A first step that tries a memory write, which a private Source refuses.
const MEMORY_PROBE = callEach([], ["memory_createMemory"]);

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

/** `user` mentions Junior at the top of the channel, as `app_mention`. */
const mentionFrom = async (
  fixture: Fixture,
  args: { user: string; ts: string; channelType?: string },
) =>
  await fixture.slackEvent({
    type: "app_mention",
    user: args.user,
    text: `<@${TEST_BOT_USER_ID}> check the deploy`,
    channel: TEST_CHANNEL_ID,
    ts: fixture.slackTs(args.ts),
    event_ts: fixture.slackTs(args.ts),
    ...(args.channelType ? { channel_type: args.channelType } : undefined),
  });

/** The Turn refused the memory write of `MEMORY_PROBE`. */
const memoryWritesDisabled = (fixture: Fixture) =>
  toolResults(fixture.model.agentPrompts().at(-1)).some((result) =>
    result.startsWith(MEMORY_WRITE_REFUSAL),
  );

/** Start a Turn whose model reply waits until the Turn stops. */
async function startRunningTurn(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const reply = heldReply("Done.");
  fixture.model.reply(reply, "Later.");
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await reply.requested;
  return fixture;
}

const statusClears = (fixture: Fixture) =>
  slackApiOutbox
    .calls("assistant.threads.setStatus")
    .filter(
      (call) =>
        call.params["thread_ts"] === fixture.slackTs(THREAD_TS) &&
        call.params["status"] === "",
    );

const turnOutcomes = (events: ConversationEvent[]) =>
  completedTurns(events).map((event) => event.payload["outcome"]);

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

  describe("intake:slack-thread-routes-to-owner", () => {
    it("gives a later mention in a claimed thread to the thread's Conversation", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY, "The canary is healthy.");
      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      await fixture.mention({
        text: "and the canary",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(personMessages(events)).toHaveLength(2);
      expect(completedTurns(events)).toHaveLength(2);
      expect(await fixture.events(fixture.conversationId(LATER_TS))).toEqual(
        [],
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        REPLY,
        "The canary is healthy.",
      ]);
    });
  });

  describe("intake:slack-actor-profile", () => {
    it("runs a mention as its author, with the author's Slack profile", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      expect(
        messageTexts(fixture.model.agentPrompts()[0]!).join("\n"),
      ).toContain(
        `<actor>\n- full_name: Test User\n- user_name: testuser\n- user_id: ${TEST_USER_ID}\n</actor>`,
      );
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

  describe("intake:web-to-slack-conversation-destination", () => {
    it("keeps the reply to a dashboard message in a Slack thread off Slack", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY, "The dashboard reply.");
      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const conversationId = fixture.conversationId(THREAD_TS);
      await fixture.webJoin(conversationId);
      await fixture.webMessage({ text: "and the canary?", conversationId });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      expect(
        (await fixture.events(conversationId)).flatMap((event) =>
          event.type === "message" && event.payload["role"] === "assistant"
            ? [event.payload["text"]]
            : [],
        ),
      ).toEqual([REPLY, "The dashboard reply."]);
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

  describe("intake:slack-source-visibility", () => {
    it("runs a mention in a public channel as public", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MEMORY_PROBE, REPLY);

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      expect(memoryWritesDisabled(fixture)).toBe(false);
    });

    it("runs a mention in a private channel as private", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MEMORY_PROBE, REPLY);
      queueSlackApiResponse("conversations.info", {
        body: conversationsInfoOk({ isPrivate: true, isGroup: true }),
      });

      await mentionFrom(fixture, {
        user: TEST_USER_ID,
        ts: THREAD_TS,
        channelType: "group",
      });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
      expect(memoryWritesDisabled(fixture)).toBe(true);
    });

    it("runs a direct message as private", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(MEMORY_PROBE, REPLY);

      await fixture.directMessage({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(2);
      expect(memoryWritesDisabled(fixture)).toBe(true);
    });
  });

  describe("intake:slack-workspace-membership", () => {
    it("runs a member's mention and drops an outsider's with no trace", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);
      const outsiderTs = "1712345.000900";
      const profile = usersInfoOk({ userId: "UOUTSIDER" });
      queueSlackApiResponse("users.info", {
        body: { ...profile, user: { ...profile.user, team_id: "TEXTERNAL" } },
      });

      await mentionFrom(fixture, { user: "UOUTSIDER", ts: outsiderTs });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(0);
      expect(await fixture.events(fixture.conversationId(outsiderTs))).toEqual(
        [],
      );
      expect(fixture.slackPosts(outsiderTs)).toEqual([]);
      expect(fixture.slackReactions(outsiderTs)).toEqual([]);

      await mentionFrom(fixture, { user: TEST_USER_ID, ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:slack-allowed-domains", () => {
    it("runs a mention from an allowed domain and drops one from outside it", async () => {
      const fixture = await createEngineFixture({
        engine,
        allowedDomains: ["example.com"],
      });
      fixture.model.reply(REPLY);
      const emails: Record<string, string> = {
        [TEST_USER_ID]: "person@example.com",
        UCONTRACTOR: "someone@contractor.dev",
      };
      mswServer.use(
        http.post("https://slack.com/api/users.info", async ({ request }) => {
          const user = new URLSearchParams(await request.text()).get("user")!;
          return HttpResponse.json(
            usersInfoOk({ userId: user, email: emails[user] }),
          );
        }),
      );
      const contractorTs = "1712345.000900";

      await mentionFrom(fixture, { user: "UCONTRACTOR", ts: contractorTs });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(0);
      expect(fixture.slackPosts(contractorTs)).toEqual([]);

      await mentionFrom(fixture, { user: TEST_USER_ID, ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:slack-allowed-bot-mention", () => {
    it("runs an allowed bot's mention and drops another bot's", async () => {
      const fixture = await createEngineFixture({
        engine,
        allowedBotUserIds: ["UBOT"],
        allowedDomains: ["example.com"],
      });
      fixture.model.reply(REPLY);
      // Bot profiles have no email.
      mswServer.use(
        http.post("https://slack.com/api/users.info", async ({ request }) => {
          const user = new URLSearchParams(await request.text()).get("user")!;
          return HttpResponse.json(
            usersInfoOk({ userId: user, email: "", isBot: true }),
          );
        }),
      );
      const botMention = (user: string, ts: string) =>
        fixture.slackEvent({
          type: "app_mention",
          user,
          bot_id: `B${user}`,
          text: `<@${TEST_BOT_USER_ID}> check the deploy`,
          channel: TEST_CHANNEL_ID,
          ts: fixture.slackTs(ts),
          event_ts: fixture.slackTs(ts),
        });
      const otherTs = "1712345.000900";

      await botMention("UOTHERBOT", otherTs);
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(0);
      expect(fixture.slackPosts(otherTs)).toEqual([]);

      await botMention("UBOT", THREAD_TS);
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:slack-native-stop-button", () => {
    it("stops the running Turn and clears the Slack status", async () => {
      const fixture = await startRunningTurn(engine);

      await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
      await fixture.drain();

      expect(
        turnOutcomes(await fixture.events(fixture.conversationId(THREAD_TS))),
      ).toEqual(["cancelled"]);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain("Done.");
      expect(statusClears(fixture).length).toBeGreaterThan(0);
    });

    it("takes a second press with the same event_ts as a duplicate", async () => {
      const fixture = await startRunningTurn(engine);
      const acks = () =>
        fixture.slackPosts(THREAD_TS).filter((text) => text === SLACK_STOP_ACK);
      await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
      await fixture.drain();
      const clears = statusClears(fixture).length;
      expect(acks()).toHaveLength(1);

      await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
      await fixture.drain();

      expect(statusClears(fixture)).toHaveLength(clears);
      expect(acks()).toHaveLength(1);
    });

    it("posts no ack when nothing runs", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY);
      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      await fixture.stopButton({ eventTs: LATER_TS, threadTs: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual([REPLY]);
    });
  });

  describe("intake:timer-watch-fires", () => {
    const timerFires = async (fixture: Fixture) => {
      await fixture.timerFires({
        conversationId: fixture.conversationId(THREAD_TS),
        intent: "Check the deploy.",
      });
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();
    };

    it("delivers a due timer once", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY, "The deploy finished.");
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();

      await timerFires(fixture);
      await fixture.heartbeat();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(2);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        REPLY,
        "The deploy finished.",
      ]);
    });

    it("delivers it once after its first queue send fails", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(REPLY, "The deploy finished.");
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();

      fixture.failNextWake();
      await timerFires(fixture);
      // The next heartbeat takes the timer again once its claim ends.
      await fixture.advanceTime(CLAIM_MS / 1000);
      await fixture.heartbeat();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(2);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        REPLY,
        "The deploy finished.",
      ]);
    });

    it("runs a timer on a root whose last Turn failed", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        { text: "", error: { status: 400, message: "Invalid request" } },
        "The deploy finished.",
      );
      await fixture.mention({ text: "check the deploy later", ts: THREAD_TS });
      await fixture.drain();

      await timerFires(fixture);

      expect(fixture.model.agentRequests()).toBe(2);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("The deploy finished.");
    });
  });

  describe("intake:unknown-webhook-platform", () => {
    it("answers 404 for a webhook that no plugin owns", async () => {
      const fixture = await createEngineFixture({ engine });

      const response = await fixture.request("/api/webhooks/nobody", {
        method: "POST",
        body: "{}",
      });

      expect(response.status).toBe(404);
      expect(await response.text()).toContain("Unknown platform");
    });
  });
});
