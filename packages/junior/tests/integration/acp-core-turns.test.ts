import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAcpConversations } from "@/api/acp/conversations";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { turnWakeConsumer } from "@/turn-steps/consumer";
import { placeInputs } from "@/core/turn/schedule";
import { createEngineContext } from "@/turn-steps/engine-context";
import { createTurnPlacementRules } from "@/turn-steps/placement-rules";
import { turnEndedConsumer } from "@/turn-steps/turn-ended";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import type { Delivery } from "@/delivery/deliver";
import { patchConfig } from "../fixtures/config";
import { createConversationFixture } from "../fixtures/conversation";
import { fakeModelClient } from "../fixtures/model-stream";
import { staticTools, withStepClient } from "../fixtures/turn-engine";
import { signedInViewer } from "../fixtures/user";
import { useAppContext } from "../fixtures/app-context";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";

const NO_DESTINATION: Delivery = {
  send: async () => {
    throw new Error("An ACP Turn has no Destination");
  },
};

const testApp = useAppContext();

describe("ACP prompts on the core Turn engine", () => {
  // The queue server has no consumer, so the test runs the wake itself.
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  it("finds a prompt's Turn by its input once placement gives it one", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(configured);
    const conversations = createAcpConversations(configured, {
      sql: configured.sql,
      conversationStore,
      coreTurns: createEngineContext(configured),
      eventStore: configured.stores.events,
      queue,
      state,
    });
    const send = vi.spyOn(configured.queue, "send");
    const conversationId = `local:acp:${"2".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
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

    const engineCtx = createEngineContext(configured);
    const model = fakeModelClient([
      { type: "text", text: "The deploy is green." },
    ]);
    const consumers = new Map([
      [
        TURN_WAKE_TOPIC,
        await turnWakeConsumer(engineCtx, {
          app: configured,
          client: () => model,
          bot: configured.config.bot,
          tools: withStepClient(staticTools([])),
          delivery: NO_DESTINATION,
          compat__mainWorkQueue: createVercelConversationWorkQueue(configured),
        }),
      ],
      [
        TURN_ENDED_TOPIC,
        turnEndedConsumer(
          engineCtx,
          NO_DESTINATION,
          configured,
          createVercelConversationWorkQueue(configured),
        ),
      ],
    ]);
    // Run each message that core sends, in order, as its consumer would.
    for (let sent = 0; sent < send.mock.calls.length; sent += 1) {
      const [topic, message] = send.mock.calls[sent]!;
      // Only the steps after the Turn read it, and ACP reads none of them.
      if (topic === TURN_SETTLED_TOPIC) continue;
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
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(configured);
    const conversations = createAcpConversations(configured, {
      sql: configured.sql,
      conversationStore,
      coreTurns: createEngineContext(configured),
      eventStore: configured.stores.events,
      queue,
      state,
    });
    const conversationId = `local:acp:${"3".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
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
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createConversationFixture(configured);
    const engineCtx = createEngineContext(configured);
    const conversations = createAcpConversations(configured, {
      sql: configured.sql,
      conversationStore,
      coreTurns: engineCtx,
      eventStore: configured.stores.events,
      queue,
      state,
    });
    const conversationId = `local:acp:${"4".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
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
    await placeInputs(
      engineCtx,
      conversationId,
      createTurnPlacementRules(configured),
    );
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
