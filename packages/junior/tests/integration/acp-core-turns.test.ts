import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AcpState } from "@/api/acp/state";
import { createAcpThreads } from "@/api/acp/threads";
import {
  completeAcpRequest,
  createAcpConnection,
  openAcpSse,
} from "@/api/acp/transport";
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
import { createThreadFixture } from "../fixtures/thread";
import { fakeModelClient } from "../fixtures/model-stream";
import { staticTools, withStepClient } from "../fixtures/turn-engine";
import { signedInViewer } from "../fixtures/user";
import { useAppContext } from "../fixtures/app-context";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";

const NO_DESTINATION: Delivery = {
  send: async () => {
    throw new Error("An ACP Turn has no Destination");
  },
};

const testApp = useAppContext();

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  text: string,
): Promise<string> {
  const decoder = new TextDecoder();
  let read = "";
  while (!read.includes(text)) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`ACP stream ended before ${text}`);
    read += decoder.decode(chunk.value, { stream: true });
  }
  return read;
}

describe("ACP prompts on the core Turn engine", () => {
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  it("finds a prompt's Turn by its input once placement gives it one and resumes its stream after the last sent message", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createThreadFixture(configured);
    const threads = createAcpThreads(configured, {
      sql: configured.sql,
      conversationStore,
      coreTurns: createEngineContext(configured),
      eventStore: configured.stores.events,
      queue,
      state,
    });
    const send = vi.spyOn(configured.queue, "send");
    const threadId = `local:acp:${"2".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
    await threads.create({ conversationId: threadId, user });
    const prompt = await threads.prompt({
      conversationId: threadId,
      idempotencyKey: "core-prompt",
      text: "Check the deploy.",
      user,
    });
    if (prompt.status !== "accepted") {
      throw new Error(`ACP prompt was ${prompt.status}`);
    }
    const readTurn = () =>
      threads.readTurn({
        afterCursor: prompt.afterCursor,
        conversationId: threadId,
        messageId: prompt.messageId,
        turnId: prompt.turnId,
      });

    await expect(readTurn()).resolves.toEqual({
      cursor: prompt.afterCursor,
      messages: [],
    });
    const { connectionId } = await createAcpConnection(state, "0".repeat(64));
    await completeAcpRequest({
      connectionId,
      receipt: {
        outputs: [
          {
            afterSeq: prompt.afterCursor,
            kind: "prompt",
            messageId: prompt.messageId,
            requestId: "prompt",
            turnId: prompt.turnId,
          },
        ],
        sessionId: threadId,
      },
      requestKey: "core-prompt",
      state,
    });
    let turnReads = 0;
    let itemReads = 0;
    const streamState: AcpState = {
      acquireLock: state.acquireLock.bind(state),
      appendToList: state.appendToList.bind(state),
      delete: state.delete.bind(state),
      extendLock: state.extendLock.bind(state),
      forceReleaseLock: state.forceReleaseLock.bind(state),
      get: state.get.bind(state),
      getList: async (key) => {
        itemReads += 1;
        return await state.getList(key);
      },
      releaseLock: state.releaseLock.bind(state),
      set: state.set.bind(state),
    };
    const openSessionStream = async (turnEnds = true) => {
      const response = await openAcpSse({
        conversations: {
          ...threads,
          readTurn: async (args) => {
            turnReads += 1;
            const page = await threads.readTurn(args);
            return turnEnds
              ? page
              : { cursor: page.cursor, messages: page.messages };
          },
        },
        requestSignal: new AbortController().signal,
        route: { connectionId, sessionId: threadId },
        state: streamState,
      });
      const reader = response.body?.getReader();
      if (!reader) throw new Error("ACP GET returned no stream body");
      return reader;
    };
    const ended = await openSessionStream();
    await vi.waitFor(() => {
      expect(turnReads).toBeGreaterThan(0);
    });
    await ended.cancel();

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
          compat__mainWorkQueue: createVercelThreadWorkQueue(configured),
        }),
      ],
      [
        TURN_ENDED_TOPIC,
        turnEndedConsumer(
          engineCtx,
          NO_DESTINATION,
          configured,
          createVercelThreadWorkQueue(configured),
        ),
      ],
    ]);
    for (let sent = 0; sent < send.mock.calls.length; sent += 1) {
      const [topic, message] = send.mock.calls[sent]!;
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
    const resumed = await openSessionStream(false);
    await readSseUntil(resumed, "The deploy is green.");
    const readsAfterMessage = turnReads;
    await vi.waitFor(() => {
      expect(turnReads).toBeGreaterThan(readsAfterMessage);
    });
    await resumed.cancel();
    const finished = await openSessionStream();
    const streamed = await readSseUntil(finished, '"stopReason"');
    const readsAfterResult = itemReads;
    await vi.waitFor(() => {
      expect(itemReads).toBeGreaterThan(readsAfterResult);
    });
    await finished.cancel();
    const replaced = await openSessionStream();
    const resent = await readSseUntil(replaced, '"stopReason"');
    await replaced.cancel();
    expect(streamed).not.toContain("The deploy is green.");
    expect(streamed).toContain('"id":"prompt"');
    expect(resent).not.toContain("The deploy is green.");
    expect(resent).toContain('"id":"prompt"');
  });

  it("ends a prompt that a stop dropped before placement as cancelled", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createThreadFixture(configured);
    const threads = createAcpThreads(configured, {
      sql: configured.sql,
      conversationStore,
      coreTurns: createEngineContext(configured),
      eventStore: configured.stores.events,
      queue,
      state,
    });
    const threadId = `local:acp:${"3".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
    await threads.create({ conversationId: threadId, user });
    const prompt = await threads.prompt({
      conversationId: threadId,
      idempotencyKey: "core-prompt-stopped",
      text: "Check the deploy.",
      user,
    });
    if (prompt.status !== "accepted") {
      throw new Error(`ACP prompt was ${prompt.status}`);
    }

    await expect(
      threads.cancel({ conversationId: threadId, user }),
    ).resolves.toBe("cancelled");

    await expect(
      threads.readTurn({
        afterCursor: prompt.afterCursor,
        conversationId: threadId,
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
      await createThreadFixture(configured);
    const engineCtx = createEngineContext(configured);
    const threads = createAcpThreads(configured, {
      sql: configured.sql,
      conversationStore,
      coreTurns: engineCtx,
      eventStore: configured.stores.events,
      queue,
      state,
    });
    const threadId = `local:acp:${"4".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
    await threads.create({ conversationId: threadId, user });
    const prompt = await threads.prompt({
      conversationId: threadId,
      idempotencyKey: "core-prompt-queued",
      text: "Check the deploy.",
      user,
    });
    if (prompt.status !== "accepted") {
      throw new Error(`ACP prompt was ${prompt.status}`);
    }
    await placeInputs(
      engineCtx,
      threadId,
      createTurnPlacementRules(configured),
    );
    await expect(
      threads.cancel({ conversationId: threadId, user }),
    ).resolves.toBe("cancelled");

    await expect(
      threads.readTurn({
        afterCursor: prompt.afterCursor,
        conversationId: threadId,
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
