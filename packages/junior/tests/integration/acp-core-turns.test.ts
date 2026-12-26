import { setTimeout as sleep } from "node:timers/promises";
import { staticToolDefinitions } from "@/app/tool-support/registry";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAcpConnection } from "@/api/acp/connection-state";
import { promptTurn } from "@/api/acp/prompt-turn";
import type { AcpState } from "@/api/acp/state";
import { createAcpThreads } from "@/api/acp/threads";
import { completeAcpRequest, openAcpSse } from "@/api/acp/transport";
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
import { juniorThreads } from "@/db/schema";
import { insertInboxItem } from "@/inbox-items/store";
import { questionSubject } from "@/inbox-items/access";
import { purgeThread } from "@/threads/actions/retention";
import { patchConfig } from "../fixtures/config";
import { createThreadFixture } from "../fixtures/thread";
import { createWaitUntilCollector } from "../fixtures/wait-until";
import { fakeModelClient } from "../fixtures/model-stream";
import { staticTools, withStepClient } from "../fixtures/turn-engine";
import { signedInViewer } from "../fixtures/user";
import { useAppContext } from "../fixtures/app-context";

const NO_DESTINATION: Delivery = {
  send: async () => {
    throw new Error("An ACP Turn has no Destination");
  },
};

const NEXT_MESSAGE_QUEUED_MS = 500;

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

  it("finds a prompt's Turn by its input once placement gives it one and resumes its stream after the last message the client took", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, threadStore, state } = await createThreadFixture(configured);
    const threads = createAcpThreads(configured, {
      sql: configured.sql,
      threadStore,
      coreTurns: createEngineContext(configured),
      eventStore: configured.stores.events,
      state,
      waitUntil: createWaitUntilCollector().fn,
    });
    const send = vi.spyOn(configured.queue, "send");
    const threadId = `local:acp:${"2".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
    await threads.reserve({ threadId, user });
    const prompt = await threads.prompt({
      images: [],
      threadId,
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
        threadId,
        messageId: prompt.messageId,
        turnId: prompt.turnId,
      });

    await expect(readTurn()).resolves.toEqual({
      cursor: prompt.afterCursor,
      updates: [],
    });
    const { connectionId, credentialHash } = await createAcpConnection(
      state,
      new Request("https://junior.test/api/acp"),
    );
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
    let versionReads = 0;
    const streamState: AcpState = {
      acquireLock: state.acquireLock.bind(state),
      appendToList: state.appendToList.bind(state),
      delete: state.delete.bind(state),
      extendLock: state.extendLock.bind(state),
      forceReleaseLock: state.forceReleaseLock.bind(state),
      get: async (key) => {
        if (key.endsWith(":version")) versionReads += 1;
        return await state.get(key);
      },
      getList: state.getList.bind(state),
      releaseLock: state.releaseLock.bind(state),
      set: state.set.bind(state),
    };
    const openSessionStream = async (turnEnds = true) => {
      const response = await openAcpSse({
        credentialHash,
        conversations: {
          ...threads,
          readTurn: async (args) => {
            turnReads += 1;
            const page = await threads.readTurn(args);
            return turnEnds
              ? page
              : { cursor: page.cursor, updates: page.updates };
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
          listToolDefinitions: staticToolDefinitions,
          app: configured,
          client: () => model,
          bot: configured.config.bot,
          tools: withStepClient(staticTools([])),
          delivery: NO_DESTINATION,
        }),
      ],
      [
        TURN_ENDED_TOPIC,
        turnEndedConsumer(engineCtx, NO_DESTINATION, configured),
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

    const turn = await promptTurn(engineCtx, {
      threadId,
      messageId: prompt.messageId,
    });
    if (turn.kind !== "turn") throw new Error(`ACP Turn was ${turn.kind}`);
    await insertInboxItem(configured, configured.sql.db(), {
      addedByTurnId: turn.turnId,
      assignedToEveryone: false,
      assigneeUserIds: [user.id],
      body: "Deploy it now?",
      kind: "action",
      nowMs: Date.now(),
      owner: { id: threadId, kind: "conversation" },
      subject: questionSubject("deploy-question"),
      threadIds: [threadId],
      title: "Deploy",
    });

    await expect(readTurn()).resolves.toMatchObject({
      updates: [
        { content: { text: "The deploy is green." } },
        { content: { text: "Deploy it now?" } },
      ],
      terminal: { outcome: "completed", status: "completed" },
    });
    const dropped = await openSessionStream();
    await readSseUntil(dropped, "The deploy is green.");
    await sleep(NEXT_MESSAGE_QUEUED_MS);
    await dropped.cancel();
    const resumed = await openSessionStream(false);
    await readSseUntil(resumed, "Deploy it now?");
    const readsAfterMessage = turnReads;
    await vi.waitFor(() => {
      expect(turnReads).toBeGreaterThan(readsAfterMessage);
    });
    await resumed.cancel();
    const finished = await openSessionStream();
    const streamed = await readSseUntil(finished, '"stopReason"');
    const readsAfterResult = versionReads;
    await vi.waitFor(() => {
      expect(versionReads).toBeGreaterThan(readsAfterResult);
    });
    await finished.cancel();
    const replaced = await openSessionStream();
    const resent = await readSseUntil(replaced, '"stopReason"');
    await replaced.cancel();
    expect(streamed).not.toContain("The deploy is green.");
    expect(streamed).not.toContain("Deploy it now?");
    expect(streamed).toContain('"id":"prompt"');
    expect(resent).not.toContain("The deploy is green.");
    expect(resent).not.toContain("Deploy it now?");
    expect(resent).toContain('"id":"prompt"');

    await configured.sql
      .db()
      .update(juniorThreads)
      .set({ visibility: "public" })
      .where(eq(juniorThreads.threadId, threadId));
    await purgeThread(configured, threadId, { nowMs: Date.now() });
    await expect(threads.readMessages(threadId)).resolves.toEqual([]);
  });

  it("ends a prompt that a stop dropped before placement as cancelled", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, threadStore, state } = await createThreadFixture(configured);
    const threads = createAcpThreads(configured, {
      sql: configured.sql,
      threadStore,
      coreTurns: createEngineContext(configured),
      eventStore: configured.stores.events,
      state,
      waitUntil: createWaitUntilCollector().fn,
    });
    const threadId = `local:acp:${"3".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
    await threads.reserve({ threadId, user });
    const prompt = await threads.prompt({
      images: [],
      threadId,
      idempotencyKey: "core-prompt-stopped",
      text: "Check the deploy.",
      user,
    });
    if (prompt.status !== "accepted") {
      throw new Error(`ACP prompt was ${prompt.status}`);
    }

    await expect(threads.cancel({ threadId, user })).resolves.toBe("cancelled");

    await expect(
      threads.readTurn({
        afterCursor: prompt.afterCursor,
        threadId,
        messageId: prompt.messageId,
        turnId: prompt.turnId,
      }),
    ).resolves.toEqual({
      cursor: prompt.afterCursor,
      updates: [],
      terminal: { outcome: "cancelled", status: "completed" },
    });
  });

  it("ends a prompt as cancelled when a stop cancels its Turn before it starts", async () => {
    const configured = patchConfig(testApp(), {
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, threadStore, state } = await createThreadFixture(configured);
    const engineCtx = createEngineContext(configured);
    const threads = createAcpThreads(configured, {
      sql: configured.sql,
      threadStore,
      coreTurns: engineCtx,
      eventStore: configured.stores.events,
      state,
      waitUntil: createWaitUntilCollector().fn,
    });
    const threadId = `local:acp:${"4".repeat(32)}`;
    const user = await signedInViewer(configured, actor.email);
    await threads.reserve({ threadId, user });
    const prompt = await threads.prompt({
      images: [],
      threadId,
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
    await expect(threads.cancel({ threadId, user })).resolves.toBe("cancelled");

    await expect(
      threads.readTurn({
        afterCursor: prompt.afterCursor,
        threadId,
        messageId: prompt.messageId,
        turnId: prompt.turnId,
      }),
    ).resolves.toEqual({
      cursor: prompt.afterCursor,
      updates: [],
      terminal: { outcome: "cancelled", status: "completed" },
    });
  });
});
