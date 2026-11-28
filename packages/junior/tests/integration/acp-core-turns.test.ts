import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createAcpConversations } from "@/api/acp/conversations";
import { getChatConfig } from "@/chat/config";
import { getConversationEventStore } from "@/chat/db";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { getQueueProvider } from "@/chat/queue/provider";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { turnWakeConsumer } from "@/turn-steps/consumer";
import { placeInputs } from "@/core/turn/schedule";
import { createEngineContext } from "@/turn-steps/engine-context";
import { turnPlacementRules } from "@/turn-steps/placement-rules";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import { installTestAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";
import {
  closeConversationFixture,
  createConversationFixture,
} from "../fixtures/conversation";
import { fakeModelClient } from "../fixtures/model-stream";
import { staticTools } from "../fixtures/turn-engine";
import { signedInViewer } from "../fixtures/user";

describe("ACP prompts on the core Turn engine", () => {
  // The queue server has no consumer, so the test runs the wake itself.
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  afterEach(async () => {
    await closeConversationFixture();
  });

  it("finds a prompt's Turn by its input once placement gives it one", async () => {
    patchConfig({
      turnEngine: "core",
      queue: { ...getChatConfig().queue, apiUrl: queueServer.url.href },
    });
    // The app context builds its queue client from this config.
    installTestAppContext({ config: getChatConfig() });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture();
    const conversations = createAcpConversations({
      conversationStore,
      coreTurns: createEngineContext(getChatConfig()),
      eventStore: getConversationEventStore(),
      queue,
      state,
    });
    const send = vi.spyOn(getQueueProvider(), "send");
    const conversationId = `local:acp:${"2".repeat(32)}`;
    const user = await signedInViewer(actor.email);
    await conversations.create({ conversationId, user });
    const prompt = await conversations.prompt({
      conversationId,
      idempotencyKey: "core-prompt",
      text: "Check the deploy.",
      user,
    });
    if (prompt.status !== "accepted") {
      throw new Error(`ACP prompt was ${prompt.status}`);
    }
    const readTurn = () =>
      conversations.readTurn({
        afterCursor: prompt.afterCursor,
        conversationId,
        messageId: prompt.messageId,
        turnId: prompt.turnId,
      });

    // The input waits for placement, so it has no Turn yet.
    await expect(readTurn()).resolves.toEqual({
      cursor: prompt.afterCursor,
      messages: [],
    });

    const engineCtx = createEngineContext(getChatConfig());
    const consumers = new Map([
      [
        TURN_WAKE_TOPIC,
        await turnWakeConsumer(engineCtx, {
          client: fakeModelClient([
            { type: "text", text: "The deploy is green." },
          ]),
          bot: getChatConfig().bot,
          tools: staticTools([]),
        }),
      ],
      [
        TURN_ENDED_TOPIC,
        turnEndedConsumer(engineCtx, {
          send: async () => {
            throw new Error("An ACP Turn has no Destination");
          },
        }),
      ],
    ]);
    // Run each message that core sends, in order, as its consumer would.
    for (let sent = 0; sent < send.mock.calls.length; sent += 1) {
      const [topic, message] = send.mock.calls[sent]!;
      await consumers.get(topic)!.handler(message, {
        consumerGroup: "test",
        createdAt: new Date(),
        deliveryCount: 1,
        messageId: `core-prompt-${sent}`,
        topicName: topic,
      });
    }

    await expect(readTurn()).resolves.toMatchObject({
      messages: [{ role: "assistant", text: "The deploy is green." }],
      terminal: { outcome: "completed", status: "completed" },
    });
  });

  it("ends a prompt that a stop dropped before placement as cancelled", async () => {
    patchConfig({
      turnEngine: "core",
      queue: { ...getChatConfig().queue, apiUrl: queueServer.url.href },
    });
    // The app context builds its queue client from this config.
    installTestAppContext({ config: getChatConfig() });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture();
    const conversations = createAcpConversations({
      conversationStore,
      coreTurns: createEngineContext(getChatConfig()),
      eventStore: getConversationEventStore(),
      queue,
      state,
    });
    const conversationId = `local:acp:${"3".repeat(32)}`;
    const user = await signedInViewer(actor.email);
    await conversations.create({ conversationId, user });
    const prompt = await conversations.prompt({
      conversationId,
      idempotencyKey: "core-prompt-stopped",
      text: "Check the deploy.",
      user,
    });
    if (prompt.status !== "accepted") {
      throw new Error(`ACP prompt was ${prompt.status}`);
    }

    // The stop comes before any wake places the input.
    await expect(conversations.cancel({ conversationId, user })).resolves.toBe(
      "cancelled",
    );

    await expect(
      conversations.readTurn({
        afterCursor: prompt.afterCursor,
        conversationId,
        messageId: prompt.messageId,
        turnId: prompt.turnId,
      }),
    ).resolves.toEqual({
      cursor: prompt.afterCursor,
      messages: [],
      terminal: { outcome: "cancelled", status: "completed" },
    });
  });

  it("ends a prompt as cancelled when a stop cancels its Turn before it starts", async () => {
    patchConfig({
      turnEngine: "core",
      queue: { ...getChatConfig().queue, apiUrl: queueServer.url.href },
    });
    // The app context builds its queue client from this config.
    installTestAppContext({ config: getChatConfig() });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture();
    const engineCtx = createEngineContext(getChatConfig());
    const conversations = createAcpConversations({
      conversationStore,
      coreTurns: engineCtx,
      eventStore: getConversationEventStore(),
      queue,
      state,
    });
    const conversationId = `local:acp:${"4".repeat(32)}`;
    const user = await signedInViewer(actor.email);
    await conversations.create({ conversationId, user });
    const prompt = await conversations.prompt({
      conversationId,
      idempotencyKey: "core-prompt-queued",
      text: "Check the deploy.",
      user,
    });
    if (prompt.status !== "accepted") {
      throw new Error(`ACP prompt was ${prompt.status}`);
    }
    // Placement gives the input a queued Turn, and the stop comes before
    // any worker claims it.
    await placeInputs(engineCtx, conversationId, turnPlacementRules);
    await expect(conversations.cancel({ conversationId, user })).resolves.toBe(
      "cancelled",
    );

    await expect(
      conversations.readTurn({
        afterCursor: prompt.afterCursor,
        conversationId,
        messageId: prompt.messageId,
        turnId: prompt.turnId,
      }),
    ).resolves.toEqual({
      cursor: prompt.afterCursor,
      messages: [],
      terminal: { outcome: "cancelled", status: "completed" },
    });
  });
});
