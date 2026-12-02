import { createMemoryState } from "@chat-adapter/state-memory";
import { afterEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { handleSlackWebhook } from "@/chat/ingress/slack-webhook";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import {
  createConversationWorkQueueTestAdapter,
  createNoopSlackWebhookRuntime,
  createSlackAdapterFixture,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../../fixtures/conversation-work";
import { createSlackWebhookTestClient } from "../../fixtures/slack/webhook-client";
import { SUITE_EXPERIMENTAL } from "../../fixtures/suite-experimental";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { authTestOk, usersInfoOk } from "../../fixtures/slack/factories/api";
import { slackEventsApiEnvelope } from "../../fixtures/slack/factories/events";
import { saveThreadHistory } from "../../fixtures/slack/thread-history";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
  queueSlackApiError,
} from "../../msw/handlers/slack-api";
import { mswServer } from "../../msw/server";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";

const testApp = useAppContext();

const SIGNING_SECRET = "test-signing-secret";

describe("Slack webhook auth boundary", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each([
    { channel: "C123", eventType: "app_mention" as const, fields: {} },
    { channel: "D123", eventType: "message" as const, fields: {} },
    { channel: "C123", eventType: "message" as const, fields: {} },
    // event.team alone cannot grant membership, even when it matches ingress.
    // https://github.com/slackapi/bolt-python/blob/eddc4766559e5dc623700015c70ea360d076dced/tests/slack_bolt/request/test_internals.py#L1055-L1081
    {
      channel: "C123",
      eventType: "message" as const,
      fields: { team: "T123" },
    },
    // Bolt's external Enterprise mention has a receiving team and an unknown
    // author workspace. Only IDs change here; keep these fields out of defaults.
    // https://github.com/slackapi/bolt-python/blob/eddc4766559e5dc623700015c70ea360d076dced/tests/slack_bolt/request/test_internals.py#L1022-L1053
    {
      channel: "C123",
      eventType: "app_mention" as const,
      fields: { team: "T123", user_team: "E123", source_team: "E123" },
    },
  ])(
    "verifies unresolved authors before accepting $eventType in $channel: $fields",
    async ({ channel, eventType, fields }) => {
      const state = createMemoryState();
      await state.connect();
      const threadTs = "1712345.0001";
      const threadId = `slack:${channel}:${threadTs}`;
      await state.subscribe(threadId);
      const queue = createConversationWorkQueueTestAdapter();
      const adapter = createSlackAdapterFixture();
      const envelope = slackEventsApiEnvelope({
        channel,
        ts: threadTs,
        threadTs,
        eventType,
        user: "U123",
        text:
          eventType === "app_mention"
            ? `<@${adapter.botUserId}> hello`
            : "hello",
      });
      Object.assign(envelope.event, fields);
      const services = {
        app: testApp(),
        getSlackAdapter: () => adapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      };

      vi.useFakeTimers({ toFake: ["Date"] });
      const profile = usersInfoOk({ userId: "U123" });
      queueSlackApiResponse("users.info", {
        body: { ...profile, user: { ...profile.user, team_id: "TEXTERNAL" } },
      });
      const rejected = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(envelope),
        services,
      });
      expect(rejected.status).toBe(200);
      expect(queue.queuedMessages()).toEqual([]);
      expect(
        await getConversationWorkState({ conversationId: threadId, state }),
      ).toBeUndefined();
      expect(
        (await testApp().stores.events.loadMessageHistory(threadId)).events,
      ).toEqual([]);
      expect(slackApiOutbox.messages()).toEqual([]);
      expect(slackApiOutbox.reactions()).toEqual([]);

      // The author asked Junior before, so the passive gate lets them in.
      await saveThreadHistory(testApp(), threadId, [
        {
          from: "U123",
          text: "what changed?",
          meta: { explicitMention: true, replied: true },
        },
      ]);
      // External users are briefly cached too. Recheck after that entry expires.
      vi.setSystemTime(Date.now() + 30_001);
      queueSlackApiResponse("users.info", {
        body: profile,
      });
      const accepted = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(envelope),
        services,
      });
      expect(accepted.status).toBe(200);
      expect(queue.queuedMessages()).toHaveLength(1);
      expect(
        getCapturedSlackApiCalls("users.info").at(-1)?.params,
      ).toMatchObject({ user: "U123" });
      await state.disconnect();
    },
  );

  it("uses mention author fields without a lookup and rejects external authors and shared channels", async () => {
    const state = createMemoryState();
    await state.connect();
    const adapter = createSlackAdapterFixture();
    const queue = createConversationWorkQueueTestAdapter();
    const threadTs = "1712345.0001";
    const threadId = `slack:C123:${threadTs}`;
    await state.subscribe(threadId);
    const services = {
      app: testApp(),
      getSlackAdapter: () => adapter,
      queue,
      runtime: createNoopSlackWebhookRuntime(),
      state,
    };
    // Bolt's mention fixture has different team and user_team values.
    // Change IDs only.
    // https://github.com/slackapi/bolt-python/blob/eddc4766559e5dc623700015c70ea360d076dced/tests/slack_bolt/request/test_internals.py#L717-L744
    // A workspace member in a channel shared with another organization
    // starts nothing: Junior is read-only there.
    const cases = [
      { team: "TEXTERNAL", shared: false, accepted: false },
      { team: "T123", shared: true, accepted: false },
      { team: "T123", shared: false, accepted: true },
    ];
    for (const [index, { team, shared, accepted }] of cases.entries()) {
      const envelope = slackEventsApiEnvelope({
        channel: "C123",
        ts: `1712345.000${index + 2}`,
        threadTs,
        text: `<@${adapter.botUserId}> hello`,
      });
      const response = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest({
          ...envelope,
          is_ext_shared_channel: shared,
          event: {
            ...envelope.event,
            team: "T123",
            user_team: team,
            source_team: team,
          },
        }),
        services,
      });
      expect(response.status).toBe(200);
      expect(queue.queuedMessages()).toHaveLength(accepted ? 1 : 0);
      const work = await getConversationWorkState({
        conversationId: threadId,
        state,
      });
      expect(work !== undefined).toBe(accepted);
    }
    expect(getCapturedSlackApiCalls("users.info")).toEqual([]);
    expect(slackApiOutbox.messages()).toEqual([]);
    await state.disconnect();
  });

  it("shares membership lookups, isolates users and workspaces, and rechecks expired access", async () => {
    const state = createMemoryState();
    await state.connect();
    const adapter = createSlackAdapterFixture();
    const queue = createConversationWorkQueueTestAdapter();
    const services = {
      app: testApp(),
      getSlackAdapter: () => adapter,
      queue,
      runtime: createNoopSlackWebhookRuntime(),
      state,
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = Date.now();
    let sequence = 1;
    const send = async (teamId = "T123", user = "U123", fields = {}) => {
      const envelope = slackEventsApiEnvelope({
        eventType: "message",
        channel: "D123",
        user,
        ts: `1712345.${String(sequence++).padStart(6, "0")}`,
        threadTs: "1712345.000001",
        text: "hello",
      });
      return await handleSlackWebhookAndFlush({
        request: slackWebhookRequest({
          ...envelope,
          team_id: teamId,
          event: { ...envelope.event, ...fields },
        }),
        services,
      });
    };
    queueSlackApiResponse("users.info", {
      body: usersInfoOk({ userId: "U123" }),
      delayMs: 50,
    });
    const responses = await Promise.all([send(), send(), send()]);
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
    expect(queue.queuedMessages()).toHaveLength(3);
    expect(getCapturedSlackApiCalls("users.info")).toHaveLength(1);

    vi.setSystemTime(startedAt + 4 * 60_000);
    expect((await send()).status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(4);
    expect(getCapturedSlackApiCalls("users.info")).toHaveLength(1);

    const profile = usersInfoOk({ userId: "UOTHER" });
    queueSlackApiResponse("users.info", {
      body: { ...profile, user: { ...profile.user, team_id: "TEXTERNAL" } },
    });
    expect((await send("T123", "UOTHER")).status).toBe(200);
    expect((await send("TOTHER", "U123")).status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(4);
    expect(getCapturedSlackApiCalls("users.info")).toHaveLength(3);

    // Cache hits do not renew the five-minute grant. Fail closed on refresh errors.
    vi.setSystemTime(startedAt + 5 * 60_000 + 1);
    queueSlackApiError("users.info", { error: "missing_scope" });
    expect((await send()).status).toBe(503);
    expect(queue.queuedMessages()).toHaveLength(4);
    // Incomplete responses must not renew the expired grant either.
    const incomplete = usersInfoOk({ userId: "U123" });
    queueSlackApiResponse("users.info", {
      body: { ...incomplete, user: { ...incomplete.user, team_id: undefined } },
    });
    expect((await send()).status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(4);

    // Errors and incomplete responses are not cached; the next lookup can succeed.
    expect((await send()).status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(5);
    expect(getCapturedSlackApiCalls("users.info")).toHaveLength(6);

    // A signed explicit external author overrides the newly cached grant.
    // user_team is documented in Slack's Enterprise event example.
    expect(
      (await send("T123", "U123", { user_team: "TEXTERNAL" })).status,
    ).toBe(200);
    expect((await send()).status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(5);
    expect(getCapturedSlackApiCalls("users.info")).toHaveLength(6);
    await state.disconnect();
  });

  it("lets only Slack authors on the allowed domains or allowed bots start a Turn", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const slack = createSlackWebhookTestClient({
      signingSecret: SIGNING_SECRET,
    });
    const waitUntil = slack.waitUntil();
    const { app } = await createTestApp({
      allowedDomains: ["example.com", "example.org"],
      conversationWorkQueue: () => queue,
      experimental: SUITE_EXPERIMENTAL,
      slack: { allowedBotUserIds: ["UBOT"] },
      waitUntil: waitUntil.fn,
    });
    await testApp().state.connect();
    // Membership and the domain check can both look up the author.
    const emails: Record<string, string> = {
      U123: "testuser@example.com",
      UCONTRACTOR: "someone@contractor.dev",
      // Bot profiles have no email.
      UBOT: "",
      UOTHERBOT: "",
    };
    mswServer.use(
      http.post("https://slack.com/api/users.info", async ({ request }) => {
        const user = new URLSearchParams(await request.text()).get("user")!;
        return HttpResponse.json(
          usersInfoOk({
            userId: user,
            email: emails[user],
            isBot: emails[user] === "",
          }),
        );
      }),
    );
    let sequence = 1;
    const mention = async (user: string) => {
      const envelope = slackEventsApiEnvelope({
        eventType: "app_mention",
        channel: "C123",
        user,
        ts: `1712345.${String(sequence++).padStart(6, "0")}`,
        text: `<@${authTestOk().user_id}> hello`,
      });
      expect((await app.fetch(slack.event(envelope))).status).toBe(200);
      await waitUntil.flush();
    };

    // Slack verifies the profile email, so its domain decides.
    await mention("U123");
    expect(queue.queuedMessages()).toHaveLength(1);

    // Junior drops the message and does not reply.
    await mention("UCONTRACTOR");
    expect(queue.queuedMessages()).toHaveLength(1);
    expect(getCapturedSlackApiCalls("chat.postEphemeral")).toEqual([]);
    expect(slackApiOutbox.messages()).toEqual([]);

    // Bots have no profile email. Only an allowed bot starts a Turn.
    await mention("UOTHERBOT");
    expect(queue.queuedMessages()).toHaveLength(1);
    await mention("UBOT");
    expect(queue.queuedMessages()).toHaveLength(2);
  });

  it("trusts a bot only when the app lists it, also without allowed domains", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const slack = createSlackWebhookTestClient({
      signingSecret: SIGNING_SECRET,
    });
    const waitUntil = slack.waitUntil();
    const { app } = await createTestApp({
      allowedDomains: [],
      conversationWorkQueue: () => queue,
      experimental: SUITE_EXPERIMENTAL,
      slack: { allowedBotUserIds: ["UBOT"] },
      waitUntil: waitUntil.fn,
    });
    await testApp().state.connect();
    let sequence = 1;
    const mention = async (user: string, botId?: string) => {
      const envelope = slackEventsApiEnvelope({
        eventType: "app_mention",
        channel: "C123",
        user,
        ts: `1712345.${String(sequence++).padStart(6, "0")}`,
        text: `<@${authTestOk().user_id}> hello`,
      });
      // Slack marks a post from an app with its bot id.
      if (botId) Object.assign(envelope.event, { bot_id: botId });
      expect((await app.fetch(slack.event(envelope))).status).toBe(200);
      await waitUntil.flush();
    };

    // Without allowed domains, every person may start a Turn.
    await mention("U123");
    expect(queue.queuedMessages()).toHaveLength(1);

    // A bot that the app does not list never does.
    await mention("UOTHERBOT", "BOTHER");
    expect(queue.queuedMessages()).toHaveLength(1);
    expect(slackApiOutbox.messages()).toEqual([]);

    await mention("UBOT", "BALLOWED");
    expect(queue.queuedMessages()).toHaveLength(2);
  });

  it.each([
    { channel: 123 },
    { files: {} },
    { blocks: [{ type: "rich_text", elements: {} }] },
    { attachments: [{ from_url: 123, title: "preview" }] },
    { ts: "not-a-timestamp" },
    { thread_ts: "99999999999999999" },
  ])("rejects malformed signed payloads: %j", async (invalidFields) => {
    const client = createSlackWebhookTestClient({
      signingSecret: SIGNING_SECRET,
    });
    const waitUntil = client.waitUntil();
    const queue = createConversationWorkQueueTestAdapter();
    const adapter = createSlackAdapterFixture();
    const envelope = slackEnvelope({});
    const response = await handleSlackWebhook({
      request: slackWebhookRequest({
        ...envelope,
        event: { ...envelope.event, ...invalidFields },
      }),
      waitUntil: waitUntil.fn,
      services: {
        app: testApp(),
        getSlackAdapter: () => adapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
      },
    });
    expect(response.status).toBe(400);
    expect(queue.sentRecords()).toEqual([]);
    expect(waitUntil.pendingCount()).toBe(0);
    expect(slackApiOutbox.messages()).toEqual([]);
    expect(slackApiOutbox.reactions()).toEqual([]);
  });

  it("preserves rich message fields through validation and durable handoff", async () => {
    const state = createMemoryState();
    const adapter = createSlackAdapterFixture();
    const queue = createConversationWorkQueueTestAdapter();
    const envelope = slackEnvelope({
      eventType: "message",
      channel: "D123",
      threadTs: "1712345.0001",
    });
    const event = {
      ...envelope.event,
      subtype: "file_share",
      blocks: [
        {
          type: "rich_text",
          elements: [
            {
              type: "rich_text_list",
              style: "bullet",
              elements: [
                {
                  type: "rich_text_section",
                  elements: [{ type: "text", text: "nested" }],
                },
              ],
            },
          ],
        },
      ],
      files: [
        {
          id: "F123",
          name: "note.txt",
          mimetype: "text/plain",
          url_private: "https://files.slack.com/note.txt",
        },
      ],
      attachments: [
        {
          from_url: "https://example.com/task",
          title: "Task",
          text: "Details",
          fields: [{ title: "Status", value: "open" }],
        },
      ],
    };
    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest({ ...envelope, event }),
      services: {
        app: testApp(),
        getSlackAdapter: () => adapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });
    expect(response.status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(1);
    const work = await getConversationWorkState({
      conversationId: "slack:D123:1712345.0001",
      state,
    });
    expect(work?.messages[0]?.input.metadata?.["message"]).toMatchObject({
      raw: event,
      attachments: [{ type: "file", name: "note.txt", mimeType: "text/plain" }],
      links: [
        {
          url: "https://example.com/task",
          title: "Task",
          description: "Details",
        },
      ],
    });
    await state.disconnect();
  });

  it("rejects invalid Slack signatures before durable state is required", async () => {
    const client = createSlackWebhookTestClient({
      signingSecret: SIGNING_SECRET,
    });
    const queue = createConversationWorkQueueTestAdapter();
    const waitUntil = client.waitUntil();
    const adapter = createJuniorSlackAdapter({
      botToken: "xoxb-test-token",
      botUserId: "U0BOT",
      signingSecret: SIGNING_SECRET,
    });

    const response = await handleSlackWebhook({
      request: client.invalidSignature({ type: "event_callback" }),
      waitUntil: waitUntil.fn,
      services: {
        app: testApp(),
        getSlackAdapter: () => adapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
      },
    });

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Invalid signature");
    expect(queue.sentRecords()).toEqual([]);
    expect(waitUntil.pendingCount()).toBe(0);
  });
});
