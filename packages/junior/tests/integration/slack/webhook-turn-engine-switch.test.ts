import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context-types";
import { createSlackActor } from "@/chat/actor";
import { readRootThread } from "@/chat/child-agents/root-thread";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { stopThreadTree } from "@/threads/session-stop";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import { withThreadEventLock } from "@/thread-events/lock";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { placeInputs } from "@/core/turn/schedule";
import { claimTurn } from "@/core/turn/state";
import {
  juniorThreadEvents,
  juniorIdentities,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import { createEngineContext } from "@/turn-steps/engine-context";
import { createTurnPlacementRules } from "@/turn-steps/placement-rules";
import {
  SLACK_BOT_USER_ID,
  createThreadWorkHarness,
  createThreadWorkQueueTestAdapter,
  createNoopSlackWebhookRuntime,
  createSlackAdapterFixture,
  deferred,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../../fixtures/thread-work";
import { finishRun } from "../../fixtures/thread-input";
import { patchConfig } from "../../fixtures/config";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { useAppContext } from "../../fixtures/app-context";
import { joinSlackThreads } from "@/turn-steps/slack-activity";

const testApp = useAppContext();
let configured: AppContext | undefined;
beforeEach(() => {
  configured = undefined;
});
const app = () => configured ?? testApp();

async function slackIdentityId(userId: string): Promise<string> {
  const rows = await app()
    .sql.db()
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

async function coreRows(conversationId: string) {
  const [turns, inputs] = await Promise.all([
    app()
      .sql.db()
      .select({ id: juniorTurns.id, state: juniorTurns.state })
      .from(juniorTurns)
      .where(eq(juniorTurns.conversationId, conversationId)),
    app()
      .sql.db()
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
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  async function sendSlack(
    envelope: unknown,
    queue = createThreadWorkQueueTestAdapter(),
  ) {
    const state = app().state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();
    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(envelope),
      services: {
        app: app(),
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
    configured = patchConfig(app(), {
      turnEngine: "core",
      queue: { ...app().config.queue, apiUrl: queueServer.url.href },
    });
  }

  const place = () =>
    placeInputs(
      createEngineContext(app()),
      conversationId,
      createTurnPlacementRules(app()),
    );

  it("sends a mention to main's mailbox by default", async () => {
    const { queue, state } = await sendSlack(mention);

    expect(queue.queuedMessages()).toEqual([
      expect.objectContaining({ conversationId }),
    ]);
    const work = await getThreadWorkState({ conversationId, state });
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

    const sentAtMs = Date.now();
    const { queue, state } = await sendSlack(mention);
    const receivedByMs = Date.now();
    await sendSlack(mention, queue);

    expect(queue.queuedMessages()).toEqual([]);
    await expect(
      getThreadWorkState({ conversationId, state }),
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
          text: "deploy status",
          compat__slackText: "<@U0BOT> deploy status",
          actor: {
            platform: "slack",
            teamId: "T123",
            userId: "U123",
            email: "u123@example.com",
            fullName: "Test User",
            userName: "testuser",
          },
          receivedAtMs: expect.toSatisfy(
            (at: number) => at >= sentAtMs && at <= receivedByMs,
          ),
          slackChannel: {
            visibility: "public",
            channelType: "channel",
            botUserId: "U0BOT",
          },
          slackReceipt: true,
          compat__message: {
            authorIdentityId: expect.any(String),
            meta: {
              attachmentCount: 0,
              author: {
                fullName: "Test User",
                isBot: false,
                userId: "U123",
                userName: "testuser",
              },
              explicitMention: true,
              imagesHydrated: true,
              slackFileIds: [],
              slackTs: "1712345.0001",
              source: "slack",
              trustedAuthor: true,
            },
          },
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
          visibility: "public",
        },
        sentAt: new Date(1_712_345_000),
      }),
    ]);
    const [identity] = await app()
      .sql.db()
      .select({
        displayName: juniorIdentities.displayName,
        handle: juniorIdentities.handle,
      })
      .from(juniorIdentities)
      .where(eq(juniorIdentities.id, await slackIdentityId("U123")));
    expect(identity).toEqual({ displayName: "Test User", handle: "testuser" });
  });

  const allowedBotMention = {
    ...mention,
    event: { ...mention.event, user: "UBOT", bot_id: "BBOT" },
  };
  const allowBot = () => {
    configured = patchConfig(app(), {
      trust: { ...app().config.trust, allowedBotUserIds: ["UBOT"] },
    });
  };

  it("keeps the receipt of a mention that core saved when its wake fails on the core Turn engine", async () => {
    configured = patchConfig(app(), {
      turnEngine: "core",
      queue: { ...app().config.queue, apiUrl: "http://127.0.0.1:9/" },
    });
    const state = app().state;
    await state.connect();
    const slackAdapter = createSlackAdapterFixture();

    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(mention),
      services: {
        app: app(),
        getSlackAdapter: () => slackAdapter,
        queue: createThreadWorkQueueTestAdapter(),
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });

    expect(response.status).toBe(503);
    await expect(coreRows(conversationId)).resolves.toMatchObject({
      inputs: [{ turnId: null }],
    });
    expect(slackApiOutbox.reactionAdds()).toHaveLength(1);
    expect(slackApiOutbox.reactionRemovals()).toEqual([]);
  });

  it("binds an allowed bot's Identity to its mention in main's mailbox", async () => {
    allowBot();

    const { state } = await sendSlack(allowedBotMention);

    const work = await getThreadWorkState({ conversationId, state });
    expect(work?.execution.pendingMessages).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          authorId: "UBOT",
          authorIdentityId: await slackIdentityId("UBOT"),
        }),
      }),
    ]);
  });

  it("stores an allowed bot's mention with no author Identity, so Guardian reads it as an agent's", async () => {
    allowBot();
    const work = await createThreadWorkHarness(app(), {
      run: async (run) => await finishRun(app(), run, { finalText: "Done." }),
    });
    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(allowedBotMention),
      services: {
        app: app(),
        getSlackAdapter: () => work.adapter,
        queue: work.queue,
        runtime: work.runtime,
        state: work.state,
      },
    });
    expect(response.status).toBe(200);
    await work.process(work.queue.takeMessage());

    await expect(
      app()
        .sql.db()
        .select({ actorIdentityId: juniorThreadEvents.actorIdentityId })
        .from(juniorThreadEvents)
        .where(
          and(
            eq(juniorThreadEvents.conversationId, conversationId),
            eq(juniorThreadEvents.type, "message"),
          ),
        ),
    ).resolves.toEqual([{ actorIdentityId: null }]);
    await expect(
      readRootThread(app(), {
        actor: createSlackActor("T123", "UBOT", null),
        conversationId,
      }),
    ).resolves.toMatchObject({
      messages: [{ author: "agent", text: expect.any(String) }],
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
    await claimTurn(createEngineContext(app()), turn!.id);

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
    const {
      turns: [turn],
      inputs,
    } = await coreRows(conversationId);
    await expect(state.isSubscribed(conversationId)).resolves.toBe(false);
    await claimTurn(createEngineContext(app()), turn!.id);
    await joinSlackThreads(state, inputs);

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
    await claimTurn(createEngineContext(app()), first!.id);
    await sendSlack(threadMessage("and the canary", "1712345.0030"), queue);

    await sendSlack(threadMessage("stop", "1712345.0020"), queue);

    let turns = await inputTurns();
    expect(turns["1712345.0001"]).toBe(first!.id);
    await expect(stateOf(first!.id)).resolves.toBe("cancelled");
    expect(turns["1712345.0030"]).toBeNull();
    await expect(
      getThreadStoppedAtMs(app(), conversationId),
    ).resolves.toBeUndefined();

    await sendSlack(threadMessage("stop", "1712345.0040"), queue);
    const canary = (await coreRows(conversationId)).inputs.find((input) =>
      input.idempotencyKey.endsWith("1712345.0030"),
    );
    expect(canary).toMatchObject({ turnId: null, droppedAt: expect.any(Date) });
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
    await expect(getThreadStoppedAtMs(app(), conversationId)).resolves.toBe(
      1_712_345_004,
    );

    await sendSlack(
      threadMessage("check the next deploy", "1712345.0050"),
      queue,
    );
    await place();
    turns = await inputTurns();
    await expect(stateOf(turns["1712345.0050"])).resolves.toBe("queued");
    await expect(
      getThreadStoppedAtMs(app(), conversationId),
    ).resolves.toBeUndefined();
  });

  it("drops a mention sent before a stop that intake stored while the stop held the Conversation lock", async () => {
    useCoreEngine();
    const { queue } = await sendSlack(mention);
    await place();
    const stopping = deferred();
    const locked = deferred();
    const stop = withThreadEventLock(app().sql, conversationId, async () => {
      locked.resolve();
      await stopping.promise;
      await stopThreadTree(app(), [conversationId], {
        sentAtOrBeforeMs: 1_712_345_002,
        stoppedAtMs: 1_712_345_002,
      });
    });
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
    await expect(getThreadStoppedAtMs(app(), conversationId)).resolves.toBe(
      1_712_345_002,
    );
  });

  it("drops a mention that intake stores while a stop with no cutoff waits for the lock", async () => {
    useCoreEngine();
    const { queue } = await sendSlack(mention);
    await place();
    const locked = deferred();
    const release = deferred();
    const holder = withThreadEventLock(app().sql, conversationId, async () => {
      locked.resolve();
      await release.promise;
    });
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
    const stopping = stopThreadTree(app(), [conversationId], {
      stoppedAtMs: 1_712_345_002,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stoppedWhileLocked = await getThreadStoppedAtMs(
      app(),
      conversationId,
    );
    release.resolve();
    await Promise.all([holder, sending, stopping]);

    const { inputs } = await coreRows(conversationId);
    const later = inputs.find((input) =>
      input.idempotencyKey.endsWith("1712345.0030"),
    );
    expect(stoppedWhileLocked).toBeUndefined();
    expect(later).toMatchObject({ turnId: null, droppedAt: expect.any(Date) });
    await expect(getThreadStoppedAtMs(app(), conversationId)).resolves.toBe(
      1_712_345_002,
    );
  });
});
