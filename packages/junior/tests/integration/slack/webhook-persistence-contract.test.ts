import type { AppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import { and, eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { juniorIdentities } from "@/db/schema";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import { authTestOk, usersInfoOk } from "../../fixtures/slack/factories/api";
import {
  queueSlackApiError,
  queueSlackApiResponse,
} from "../../msw/handlers/slack-api";
import {
  SLACK_BOT_USER_ID,
  SLACK_SIGNING_SECRET,
  createConversationWorkQueueTestAdapter,
  createNoopSlackWebhookRuntime,
  createSlackAdapterFixture,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../../fixtures/conversation-work";
import { readProxyProperty } from "../../fixtures/proxy-property";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { patchConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { mswServer } from "../../msw/server";
import { createSlackActor } from "@/chat/actor";
import { readRootConversation } from "@/chat/child-agents/root-conversation";

const testApp = useAppContext();

/** Read the Identity id that Slack ingress saved for one author. */
async function slackIdentityId(
  app: AppContext,
  userId: string,
): Promise<string> {
  const rows = await app.sql
    .db()
    .select({ id: juniorIdentities.id })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, "slack"),
        eq(juniorIdentities.providerSubjectId, userId),
      ),
    );
  const id = rows[0]?.id;
  if (!id) throw new Error(`No Slack Identity for ${userId}`);
  return id;
}

function failIsSubscribed(state: StateAdapter): StateAdapter {
  return new Proxy(state, {
    get(target, prop) {
      if (prop === "isSubscribed") {
        return async () => {
          throw new Error("transient state read failure");
        };
      }
      const value = readProxyProperty(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("Slack webhook persistence contract", () => {
  it.each([
    {
      label: "app mention",
      envelope: slackEnvelope({
        text: `<@${SLACK_BOT_USER_ID}> deploy status`,
      }),
    },
    {
      label: "direct message",
      envelope: slackEnvelope({
        channel: "D123",
        eventType: "message",
        text: "deploy status",
      }),
    },
  ])(
    "returns retryable response when $label persistence fails",
    async (args) => {
      const queue = createConversationWorkQueueTestAdapter();
      queue.rejectSends();
      const state = testApp().state;
      await state.connect();
      const slackAdapter = createSlackAdapterFixture();

      const response = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(args.envelope),
        services: {
          app: testApp(),
          getSlackAdapter: () => slackAdapter,
          queue,
          runtime: createNoopSlackWebhookRuntime(),
          state,
        },
      });

      expect(response.status).toBe(503);
      expect(queue.queuedMessages()).toEqual([]);
    },
  );

  it("accepts a mention even when its receipt reaction is rate limited", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = testApp().state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    queueSlackApiError("reactions.add", {
      error: "ratelimited",
      status: 429,
      headers: { "retry-after": "60" },
    });

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({ text: `<@${SLACK_BOT_USER_ID}> deploy status` }),
      ),
      services: {
        app: testApp(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(1);
    expect(slackApiOutbox.reactionAdds()).toHaveLength(1);
    expect(slackApiOutbox.reactionAdds()[0]?.params).toMatchObject({
      channel: "C123",
      name: "eyes",
      timestamp: "1712345.0001",
    });
  });

  it("returns retryable response when a routing-state read fails before persistence", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = testApp().state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({ eventType: "message", text: "no mention here" }),
      ),
      services: {
        app: testApp(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state: failIsSubscribed(state),
      },
    });

    expect(response.status).toBe(503);
    expect(queue.queuedMessages()).toEqual([]);
  });

  it("acks unsubscribed channel chatter without retry when routing state is healthy", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = testApp().state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({ eventType: "message", text: "no mention here" }),
      ),
      services: {
        app: testApp(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(200);
    expect(queue.queuedMessages()).toEqual([]);
  });

  it.each([
    {
      label: "app_mention",
      eventType: "app_mention" as const,
    },
    {
      label: "message",
      eventType: "message" as const,
    },
  ])(
    "acks a code-only bot mention on $label without queueing work",
    async (args) => {
      const queue = createConversationWorkQueueTestAdapter();
      const state = testApp().state;
      await state.connect();
      const slackAdapter = createSlackAdapterFixture();
      const codeOnlyText = "docs say use `" + `<@${SLACK_BOT_USER_ID}>` + "`";

      const response = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(
          slackEnvelope({
            eventType: args.eventType,
            text: codeOnlyText,
          }),
        ),
        services: {
          app: testApp(),
          getSlackAdapter: () => slackAdapter,
          queue,
          runtime: createNoopSlackWebhookRuntime(),
          state,
        },
      });

      expect(response.status).toBe(200);
      expect(queue.queuedMessages()).toEqual([]);
    },
  );

  it("acks a mention that Junior posted without queueing work", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = testApp().state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({
          text: `<@${SLACK_BOT_USER_ID}> do not respond`,
          user: SLACK_BOT_USER_ID,
        }),
      ),
      services: {
        app: testApp(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(200);
    expect(queue.queuedMessages()).toEqual([]);
  });

  it("stores subscribed non-mention messages as history without worker work when passive routing is off", async () => {
    const configured = patchConfig(testApp(), {
      experimental: {},
      trust: { ...testApp().config.trust, allowedDomains: ["example.com"] },
    });
    const emails: Record<string, string> = {
      U123: "testuser@example.com",
      UTEAMMATE: "teammate@example.com",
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
    const queue = createConversationWorkQueueTestAdapter();
    const state = configured.state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const threadTs = "1712345.000800";
    const slackThreadId = `slack:C123:${threadTs}`;
    await state.subscribe(slackThreadId);

    const reply = async (user: string, text: string, ts: string) => {
      const response = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(
          slackEnvelope({ eventType: "message", text, threadTs, ts, user }),
        ),
        services: {
          app: configured,
          getSlackAdapter: () => slackAdapter,
          queue,
          runtime: createNoopSlackWebhookRuntime(),
          state,
        },
      });
      expect(response.status).toBe(200);
    };
    await reply("U123", "follow-up without another mention", "1712345.000801");
    // Only an author on the allowed domains is marked trusted.
    await reply("UTEAMMATE", "yes, go ahead", "1712345.000802");
    await reply("UCONTRACTOR", "yes, also delete it", "1712345.000803");

    expect(queue.queuedMessages()).toEqual([]);
    const history =
      await configured.stores.events.loadMessageHistory(slackThreadId);
    expect(history.events).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          type: "message",
          text: "follow-up without another mention",
          authorIdentityId: await slackIdentityId(configured, "U123"),
          meta: expect.objectContaining({
            replied: false,
            skippedReason: "passive_disabled:passive-routing",
            trustedAuthor: true,
          }),
        }),
      }),
      expect.objectContaining({
        data: expect.objectContaining({
          text: "yes, go ahead",
          meta: expect.objectContaining({ trustedAuthor: true }),
        }),
      }),
      expect.objectContaining({
        data: expect.objectContaining({
          text: "yes, also delete it",
          meta: expect.not.objectContaining({ trustedAuthor: true }),
        }),
      }),
    ]);
    // Guardian reads an untrusted reply as context, never as a yes.
    const root = await readRootConversation(configured, {
      actor: createSlackActor("T123", "U123", null),
      conversationId: slackThreadId,
    });
    expect(root?.messages.map((message) => message.author)).toEqual([
      "user",
      "other person",
      "untrusted person",
    ]);
  });

  it("keeps passive-routing history on the bound Conversation", async () => {
    const configured = patchConfig(testApp(), { experimental: {} });
    const queue = createConversationWorkQueueTestAdapter();
    const state = configured.state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const conversationStore = configured.stores.conversations;
    const conversationId = "agent-dispatch:bound-passive-history";
    const threadTs = "1712345.000820";
    const slackThreadId = `slack:C123:${threadTs}`;
    await conversationStore.recordActivity({
      conversationId,
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "C123",
      },
      nowMs: 1_000,
    });
    await conversationStore.bindProviderConversation({
      conversationId,
      provider: "slack",
      providerDestinationId: "C123",
      providerTenantId: "T123",
      providerConversationId: threadTs,
    });
    await state.subscribe(slackThreadId);

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({
          eventType: "message",
          text: "bound thread follow-up",
          threadTs,
          ts: "1712345.000821",
        }),
      ),
      services: {
        app: configured,
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(200);
    expect(queue.queuedMessages()).toEqual([]);
    await expect(
      configured.stores.events.loadMessageHistory(conversationId),
    ).resolves.toEqual({
      events: [
        expect.objectContaining({
          data: expect.objectContaining({
            type: "message",
            text: "bound thread follow-up",
          }),
        }),
      ],
      historyFromSeq: expect.any(Number),
    });
    await expect(
      configured.stores.events.loadMessageHistory(slackThreadId),
    ).resolves.toEqual({
      events: [],
      historyFromSeq: expect.any(Number),
    });
  });

  it("keeps a stopped thread subscribed without enqueuing mailbox work when passive routing is off", async () => {
    const configured = patchConfig(testApp(), { experimental: {} });
    const queue = createConversationWorkQueueTestAdapter();
    const state = configured.state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const threadTs = "1712345.000810";
    const canonicalSlackThreadId = `slack:C123:${threadTs}`;
    await state.subscribe(canonicalSlackThreadId);

    for (const message of [
      { text: "<@UOTHER> stop", ts: "1712345.000811" },
      { text: `<@${SLACK_BOT_USER_ID}> stop`, ts: "1712345.000812" },
    ]) {
      const response = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(
          slackEnvelope({
            eventType: "message",
            text: message.text,
            threadTs,
            ts: message.ts,
          }),
        ),
        services: {
          app: configured,
          getSlackAdapter: () => slackAdapter,
          queue,
          runtime: createNoopSlackWebhookRuntime(),
          state,
        },
      });
      expect(response.status).toBe(200);
      await expect(state.isSubscribed(canonicalSlackThreadId)).resolves.toBe(
        true,
      );
    }
    // Stop is control flow, not a mailbox message: it never enters the
    // durable Run queue, so the stop starts no Turn.
    expect(queue.queuedMessages()).toEqual([]);
  });

  it("routes a provider conversation into its bound durable conversation", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = testApp().state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const conversationStore = testApp().stores.conversations;
    const conversationId = "agent-dispatch:bound-provider-conversation";
    const threadTs = "1712345.000900";
    await conversationStore.recordActivity({
      conversationId,
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "C123",
      },
      nowMs: 1_000,
    });
    await conversationStore.bindProviderConversation({
      conversationId,
      provider: "slack",
      providerDestinationId: "C123",
      providerTenantId: "T123",
      providerConversationId: threadTs,
    });

    const canonicalSlackThreadId = `slack:C123:${threadTs}`;
    await state.subscribe(canonicalSlackThreadId);

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({
          eventType: "message",
          text: "follow up without another mention",
          threadTs,
          ts: "1712345.001000",
        }),
      ),
      services: {
        app: testApp(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(200);
    expect(queue.sentRecords()).toEqual([
      expect.objectContaining({ conversationId }),
    ]);
    const work = await getConversationWorkState({ conversationId, state });
    expect(work?.execution.pendingMessages).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          authorId: "U123",
          authorIdentityId: await slackIdentityId(testApp(), "U123"),
        }),
      }),
    ]);
  });

  it("returns retryable response for unresolved bot identity and recovers on redelivery", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = testApp().state;
    await state.connect();
    // No configured botUserId: identity must come from auth.test at initialize.
    const slackAdapter = createJuniorSlackAdapter({
      botToken: "slack-bot-fixture",
      signingSecret: SLACK_SIGNING_SECRET,
    });
    queueSlackApiError("auth.test", { error: "invalid_auth" });
    const services = {
      app: testApp(),
      getSlackAdapter: () => slackAdapter,
      queue,
      runtime: createNoopSlackWebhookRuntime(),
      state,
    };
    const envelope = slackEnvelope({
      text: `<@${SLACK_BOT_USER_ID}> deploy status`,
    });

    const failedResponse = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(envelope),
      services,
    });

    expect(failedResponse.status).toBe(503);
    expect(queue.queuedMessages()).toEqual([]);

    // Slack redelivers: initialization must not have cached the broken
    // adapter, so a healthy auth.test resolves identity and the message routes.
    queueSlackApiResponse("auth.test", {
      body: authTestOk({ userId: SLACK_BOT_USER_ID }),
    });

    const retriedResponse = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(envelope),
      services,
    });

    expect(retriedResponse.status).toBe(200);
    expect(queue.queuedMessages()).toHaveLength(1);
  });
});
