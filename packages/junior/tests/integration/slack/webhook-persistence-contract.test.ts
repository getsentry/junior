import { getAppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import { and, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createSlackActor } from "@/chat/actor";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { getChatConfig } from "@/chat/config";
import { disconnectStateAdapter, getStateAdapter } from "@/chat/state/adapter";
import {
  closeDb,
  getConversationEventStore,
  getConversationStore,
  getDb,
  getSqlExecutor,
} from "@/chat/db";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { stopConversationTree } from "@/chat/conversations/session-stop";
import { getConversationStoppedAtMs } from "@/chat/conversations/stop-state";
import { withConversationEventLock } from "@/conversation-events/lock";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { placeInputs } from "@/core/turn/schedule";
import { claimTurn } from "@/core/turn/state";
import {
  juniorConversationEvents,
  juniorIdentities,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import { createEngineContext } from "@/turn-steps/engine-context";
import { turnPlacementRules } from "@/turn-steps/placement-rules";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import { authTestOk } from "../../fixtures/slack/factories/api";
import {
  queueSlackApiError,
  queueSlackApiResponse,
} from "../../msw/handlers/slack-api";
import {
  SLACK_BOT_USER_ID,
  SLACK_SIGNING_SECRET,
  createConversationWorkHarness,
  createConversationWorkQueueTestAdapter,
  createNoopSlackWebhookRuntime,
  createSlackAdapterFixture,
  deferred,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../../fixtures/conversation-work";
import { finishRun } from "../../fixtures/thread-input";
import { readProxyProperty } from "../../fixtures/proxy-property";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { patchConfig } from "../../fixtures/config";

/** Read the Identity id that Slack ingress saved for one author. */
async function slackIdentityId(userId: string): Promise<string> {
  const rows = await getDb()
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
  afterEach(async () => {
    await disconnectStateAdapter();
    await closeDb();
  });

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
      const state = getStateAdapter();
      await state.connect();
      const slackAdapter = createSlackAdapterFixture();

      const response = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(args.envelope),
        services: {
          app: getAppContext(),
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
    const state = getStateAdapter();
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
        app: getAppContext(),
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
    const state = getStateAdapter();
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({ eventType: "message", text: "no mention here" }),
      ),
      services: {
        app: getAppContext(),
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
    const state = getStateAdapter();
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({ eventType: "message", text: "no mention here" }),
      ),
      services: {
        app: getAppContext(),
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
      const state = getStateAdapter();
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
          app: getAppContext(),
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
    const state = getStateAdapter();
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
        app: getAppContext(),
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
    patchConfig({ experimental: {} });
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const threadTs = "1712345.000800";
    const threadId = `slack:C123:${threadTs}`;
    await state.subscribe(threadId);

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(
        slackEnvelope({
          eventType: "message",
          text: "follow-up without another mention",
          threadTs,
          ts: "1712345.000801",
        }),
      ),
      services: {
        app: getAppContext(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(200);
    expect(queue.queuedMessages()).toEqual([]);
    const history =
      await getConversationEventStore().loadMessageHistory(threadId);
    expect(history.events).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          type: "message",
          text: "follow-up without another mention",
          authorIdentityId: await slackIdentityId("U123"),
          meta: expect.objectContaining({
            replied: false,
            skippedReason: "passive_disabled:passive-routing",
          }),
        }),
      }),
    ]);
  });

  it("keeps passive-routing history on the bound Conversation", async () => {
    patchConfig({ experimental: {} });
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const conversationStore = getConversationStore();
    const conversationId = "agent-dispatch:bound-passive-history";
    const threadTs = "1712345.000820";
    const threadId = `slack:C123:${threadTs}`;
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
    await state.subscribe(threadId);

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
        app: getAppContext(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(200);
    expect(queue.queuedMessages()).toEqual([]);
    await expect(
      getConversationEventStore().loadMessageHistory(conversationId),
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
      getConversationEventStore().loadMessageHistory(threadId),
    ).resolves.toEqual({
      events: [],
      historyFromSeq: expect.any(Number),
    });
  });

  it("keeps a stopped thread subscribed without enqueuing mailbox work when passive routing is off", async () => {
    patchConfig({ experimental: {} });
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const threadTs = "1712345.000810";
    const canonicalThreadId = `slack:C123:${threadTs}`;
    await state.subscribe(canonicalThreadId);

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
          app: getAppContext(),
          getSlackAdapter: () => slackAdapter,
          queue,
          runtime: createNoopSlackWebhookRuntime(),
          state,
        },
      });
      expect(response.status).toBe(200);
      await expect(state.isSubscribed(canonicalThreadId)).resolves.toBe(true);
    }
    // Stop is control flow, not a mailbox message: it never enters the
    // durable Run queue, so the stop starts no Turn.
    expect(queue.queuedMessages()).toEqual([]);
  });

  it("routes a provider conversation into its bound durable conversation", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const conversationStore = getConversationStore();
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

    const canonicalThreadId = `slack:C123:${threadTs}`;
    await state.subscribe(canonicalThreadId);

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
        app: getAppContext(),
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
          authorIdentityId: await slackIdentityId("U123"),
        }),
      }),
    ]);
  });

  it("returns retryable response for unresolved bot identity and recovers on redelivery", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    // No configured botUserId: identity must come from auth.test at initialize.
    const slackAdapter = createJuniorSlackAdapter({
      botToken: "slack-bot-fixture",
      signingSecret: SLACK_SIGNING_SECRET,
    });
    queueSlackApiError("auth.test", { error: "invalid_auth" });
    const services = {
      app: getAppContext(),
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

/** Read the core Turns and inputs of a Conversation. */
async function coreRows(conversationId: string) {
  const [turns, inputs] = await Promise.all([
    getDb()
      .select({ id: juniorTurns.id, state: juniorTurns.state })
      .from(juniorTurns)
      .where(eq(juniorTurns.conversationId, conversationId)),
    getDb()
      .select()
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, conversationId)),
  ]);
  return { turns, inputs };
}

describe("Slack webhook Turn engine switch", () => {
  const conversationId = "slack:C123:1712345.0001";
  const mention = slackEnvelope({
    text: `<@${SLACK_BOT_USER_ID}> deploy status`,
  });
  // Core publishes each Turn message to Vercel Queues. The server keeps them
  // with no consumer, so a test reads only the stored Turn.
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  afterEach(async () => {
    await disconnectStateAdapter();
    await closeDb();
  });

  async function sendSlack(
    envelope: unknown,
    queue = createConversationWorkQueueTestAdapter(),
  ) {
    const state = getStateAdapter();
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(envelope),
      services: {
        app: getAppContext(),
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });
    expect(response.status).toBe(200);
    return { queue, state };
  }

  function useCoreEngine() {
    patchConfig({
      turnEngine: "core",
      queue: { ...getChatConfig().queue, apiUrl: queueServer.url.href },
    });
  }

  // The placement that a wake's loop runs first. The queue server has no
  // consumer, so the test runs it.
  const place = () =>
    placeInputs(
      createEngineContext(getChatConfig()),
      conversationId,
      turnPlacementRules,
    );

  it("sends a mention to main's mailbox by default", async () => {
    const { queue, state } = await sendSlack(mention);

    expect(queue.queuedMessages()).toEqual([
      expect.objectContaining({ conversationId }),
    ]);
    const work = await getConversationWorkState({ conversationId, state });
    expect(work?.execution.pendingMessages).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          text: expect.stringContaining("deploy status"),
        }),
      }),
    ]);
    await expect(coreRows(conversationId)).resolves.toEqual({
      turns: [],
      inputs: [],
    });
  });

  it("appends a mention as one waiting core input on the core Turn engine, and placement gives it a Turn", async () => {
    useCoreEngine();

    const { queue, state } = await sendSlack(mention);
    // Slack sends the event again.
    await sendSlack(mention, queue);

    expect(queue.queuedMessages()).toEqual([]);
    await expect(
      getConversationWorkState({ conversationId, state }),
    ).resolves.toBeUndefined();
    await expect(coreRows(conversationId)).resolves.toMatchObject({
      turns: [],
      inputs: [{ turnId: null, delivery: "interrupt" }],
    });
    await place();
    const { turns, inputs } = await coreRows(conversationId);
    expect(turns).toEqual([{ id: expect.any(String), state: "queued" }]);
    expect(inputs).toEqual([
      expect.objectContaining({
        turnId: turns[0]!.id,
        actorIdentityId: await slackIdentityId("U123"),
        idempotencyKey: `slack:T123:${conversationId}:1712345.0001`,
        payload: {
          text: `@${SLACK_BOT_USER_ID} deploy status`,
          actor: { platform: "slack", teamId: "T123", userId: "U123" },
        },
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: "C123",
          threadTs: "1712345.0001",
        },
        source: {
          kind: "slack",
          teamId: "T123",
          channelId: "C123",
          messageTs: "1712345.0001",
          threadTs: "1712345.0001",
          visibility: "private",
        },
        // The Slack ts, in seconds.
        sentAt: new Date(1_712_345_000),
      }),
    ]);
  });

  // Another app's bot user that the app allows. Slack sends `bot_id` with
  // the bot's `user`, so the Chat SDK marks the author as a bot.
  const allowedBotMention = {
    ...mention,
    event: { ...mention.event, user: "UBOT", bot_id: "BBOT" },
  };
  const allowBot = () =>
    patchConfig({
      trust: { ...getChatConfig().trust, allowedBotUserIds: ["UBOT"] },
    });

  it("binds an allowed bot's Identity to its mention in main's mailbox", async () => {
    allowBot();

    const { state } = await sendSlack(allowedBotMention);

    const work = await getConversationWorkState({ conversationId, state });
    expect(work?.execution.pendingMessages).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          authorId: "UBOT",
          authorIdentityId: await slackIdentityId("UBOT"),
        }),
      }),
    ]);
  });

  it("stores an allowed bot's mention with no author Identity, so Guardian reads it as another person's", async () => {
    allowBot();
    const work = await createConversationWorkHarness({
      run: async (run) => await finishRun(run, { finalText: "Done." }),
    });
    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(allowedBotMention),
      services: {
        app: getAppContext(),
        getSlackAdapter: () => work.adapter,
        queue: work.queue,
        runtime: work.runtime,
        state: work.state,
      },
    });
    expect(response.status).toBe(200);
    await work.process(work.queue.takeMessage());

    // Main stores the bot's mention with no author Identity.
    await expect(
      getDb()
        .select({ actorIdentityId: juniorConversationEvents.actorIdentityId })
        .from(juniorConversationEvents)
        .where(
          and(
            eq(juniorConversationEvents.conversationId, conversationId),
            eq(juniorConversationEvents.type, "message"),
          ),
        ),
    ).resolves.toEqual([{ actorIdentityId: null }]);
    // The bot is the Turn's Actor, but its own request never authorizes.
    await expect(
      readRootConversation({
        actor: createSlackActor("T123", "UBOT", null),
        conversationId,
      }),
    ).resolves.toMatchObject({
      messages: [{ author: "other person", text: expect.any(String) }],
    });
  });

  it("appends an allowed bot's mention as a core input with the bot's Identity on the core Turn engine", async () => {
    useCoreEngine();
    allowBot();

    await sendSlack(allowedBotMention);

    await expect(coreRows(conversationId)).resolves.toMatchObject({
      inputs: [
        {
          actorIdentityId: await slackIdentityId("UBOT"),
          payload: {
            actor: { platform: "slack", teamId: "T123", userId: "UBOT" },
          },
        },
      ],
    });
  });

  it("cancels the running core Turn when the thread stops on the core Turn engine", async () => {
    useCoreEngine();
    const { queue } = await sendSlack(mention);
    await place();
    const [turn] = (await coreRows(conversationId)).turns;
    await claimTurn(createEngineContext(getChatConfig()), turn!.id);

    await sendSlack(
      slackEnvelope({
        text: `<@${SLACK_BOT_USER_ID}> stop`,
        threadTs: "1712345.0001",
        ts: "1712345.0002",
      }),
      queue,
    );

    await expect(coreRows(conversationId)).resolves.toMatchObject({
      turns: [{ id: turn!.id, state: "cancelled" }],
    });
    expect(queue.queuedMessages()).toEqual([]);
  });

  it("cancels the running core Turn on a bare `stop` in its thread on the core Turn engine", async () => {
    useCoreEngine();
    const { queue, state } = await sendSlack(mention);
    await place();
    const [turn] = (await coreRows(conversationId)).turns;
    await claimTurn(createEngineContext(getChatConfig()), turn!.id);

    // As on main, Junior is now in the thread, so a reply with no mention
    // reaches it.
    await expect(state.isSubscribed(conversationId)).resolves.toBe(true);
    await sendSlack(
      slackEnvelope({
        eventType: "message",
        text: "stop",
        threadTs: "1712345.0001",
        ts: "1712345.0002",
      }),
      queue,
    );

    await expect(coreRows(conversationId)).resolves.toMatchObject({
      turns: [{ id: turn!.id, state: "cancelled" }],
    });
  });

  it("stops core Turns by sent time on the core Turn engine, and drops a mention sent before the stop", async () => {
    useCoreEngine();
    const threadMessage = (text: string, ts: string) =>
      slackEnvelope({
        text: `<@${SLACK_BOT_USER_ID}> ${text}`,
        threadTs: "1712345.0001",
        ts,
      });
    const inputTurns = async () =>
      Object.fromEntries(
        (await coreRows(conversationId)).inputs.map((input) => [
          input.idempotencyKey.split(":").at(-1),
          input.turnId,
        ]),
      );
    const stateOf = async (turnId: string | undefined) =>
      (await coreRows(conversationId)).turns.find((turn) => turn.id === turnId)
        ?.state;
    const { queue } = await sendSlack(mention);
    await place();
    const [first] = (await coreRows(conversationId)).turns;
    await claimTurn(createEngineContext(getChatConfig()), first!.id);
    await sendSlack(threadMessage("and the canary", "1712345.0030"), queue);

    // Slack delivers the stop, sent between the two mentions, after both.
    await sendSlack(threadMessage("stop", "1712345.0020"), queue);

    // The mention sent before the stop drops with its Turn. The later one
    // waits for the next placement and ends the stop.
    let turns = await inputTurns();
    expect(turns["1712345.0001"]).toBe(first!.id);
    await expect(stateOf(first!.id)).resolves.toBe("cancelled");
    expect(turns["1712345.0030"]).toBeNull();
    await expect(
      getConversationStoppedAtMs(conversationId),
    ).resolves.toBeUndefined();

    // A later stop drops the waiting mention, which was sent before it.
    await sendSlack(threadMessage("stop", "1712345.0040"), queue);
    const canary = (await coreRows(conversationId)).inputs.find((input) =>
      input.idempotencyKey.endsWith("1712345.0030"),
    );
    expect(canary).toMatchObject({ turnId: null, droppedAt: expect.any(Date) });
    // A mention sent before this stop but delivered after it starts no Turn
    // and leaves the Conversation stopped: placement drops it.
    await sendSlack(threadMessage("check the deploy", "1712345.0035"), queue);
    await place();
    expect(
      (await coreRows(conversationId)).inputs.find((input) =>
        input.idempotencyKey.endsWith("1712345.0035"),
      ),
    ).toMatchObject({ turnId: null, droppedAt: expect.any(Date) });
    expect(
      (await coreRows(conversationId)).turns.filter(
        (turn) => turn.state === "queued",
      ),
    ).toEqual([]);
    await expect(getConversationStoppedAtMs(conversationId)).resolves.toBe(
      1_712_345_004,
    );

    // A mention sent after the stop runs and ends it.
    await sendSlack(
      threadMessage("check the next deploy", "1712345.0050"),
      queue,
    );
    await place();
    turns = await inputTurns();
    await expect(stateOf(turns["1712345.0050"])).resolves.toBe("queued");
    await expect(
      getConversationStoppedAtMs(conversationId),
    ).resolves.toBeUndefined();
  });

  it("drops a mention sent before a stop that intake stored while the stop held the Conversation lock", async () => {
    useCoreEngine();
    const { queue } = await sendSlack(mention);
    await place();
    const stopping = deferred();
    const locked = deferred();
    // The test holds the Conversation lock and stops the Conversation under
    // it. Intake takes no lock, so it stores the mention meanwhile.
    const stop = withConversationEventLock(
      getSqlExecutor(),
      conversationId,
      async () => {
        locked.resolve();
        await stopping.promise;
        await stopConversationTree([conversationId], {
          sentAtOrBeforeMs: 1_712_345_002,
          stoppedAtMs: 1_712_345_002,
        });
      },
    );
    await locked.promise;
    await sendSlack(
      slackEnvelope({
        text: `<@${SLACK_BOT_USER_ID}> check the deploy`,
        threadTs: "1712345.0001",
        ts: "1712345.0015",
      }),
      queue,
    );
    stopping.resolve();
    await stop;
    await place();

    const { turns, inputs } = await coreRows(conversationId);
    expect(
      inputs.find((input) => input.idempotencyKey.endsWith("1712345.0015")),
    ).toMatchObject({ turnId: null, droppedAt: expect.any(Date) });
    expect(turns.map((turn) => turn.state)).toEqual(["cancelled"]);
    await expect(getConversationStoppedAtMs(conversationId)).resolves.toBe(
      1_712_345_002,
    );
  });

  it("keeps a mention that intake stores before a stop with no cutoff cancels the Turns", async () => {
    useCoreEngine();
    const { queue } = await sendSlack(mention);
    await place();
    const locked = deferred();
    const release = deferred();
    // The test holds the Conversation lock. Intake takes none, so it stores
    // the mention; the stop saves and waits for the lock to cancel the Turns.
    const holder = withConversationEventLock(
      getSqlExecutor(),
      conversationId,
      async () => {
        locked.resolve();
        await release.promise;
      },
    );
    await locked.promise;
    const sending = sendSlack(
      slackEnvelope({
        text: `<@${SLACK_BOT_USER_ID}> check the canary`,
        threadTs: "1712345.0001",
        ts: "1712345.0030",
      }),
      queue,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stopping = stopConversationTree([conversationId], {
      stoppedAtMs: 1_712_345_002,
    });
    await vi.waitFor(async () => {
      expect(await getConversationStoppedAtMs(conversationId)).toBe(
        1_712_345_002,
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    release.resolve();
    await Promise.all([holder, sending, stopping]);

    const { inputs } = await coreRows(conversationId);
    const later = inputs.find((input) =>
      input.idempotencyKey.endsWith("1712345.0030"),
    );
    // It waits for the placement that the stop's wake runs.
    expect(later).toMatchObject({ turnId: null, droppedAt: null });
    await expect(
      getConversationStoppedAtMs(conversationId),
    ).resolves.toBeUndefined();
  });
});
