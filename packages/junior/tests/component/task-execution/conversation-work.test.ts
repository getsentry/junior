import { getAppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StateAdapter } from "chat";
import { wakePausedTurn } from "@/chat/task-execution/turn-wake";
import { registerLogRecordSink, type EmittedLogRecord } from "@/chat/logging";
import { recoverConversationWork } from "@/chat/task-execution/heartbeat";
import {
  appendAndEnqueueInboundMessage,
  appendInboundMessage,
  checkInConversationWork,
  CONVERSATION_ACTIVE_INDEX_KEY,
  CONVERSATION_BY_ACTIVITY_INDEX_KEY,
  completeConversationWork,
  CONVERSATION_WORK_LEASE_TTL_MS,
  CONVERSATION_WORK_MAX_DELIVERY_ATTEMPTS,
  CONVERSATION_WORK_MAX_RETRIES,
  countPendingConversationMessages,
  drainConversationMailbox,
  getConversationWorkState,
  hasConversationStop,
  listActiveConversationIds,
  listConversationsByActivity,
  ackMessages,
  recordConversationActivity,
  requestAnotherSlice,
  requestConversationWork,
  releaseConversationWork,
  startConversationWork,
  steerWebPendingMessages,
  stopConversationWork,
  type InboundMessage,
} from "@/chat/task-execution/store";
import { deleteConversationState } from "@/chat/task-execution/state";
import {
  CONVERSATION_WORK_DEFER_DELAY_MS,
  processConversationWork,
  type ConversationWorkerContext,
} from "@/chat/task-execution/worker";
import { processConversationQueueMessage } from "@/chat/task-execution/vercel-callback";
import { closeDb } from "@/chat/db";
import type { ConversationStore } from "@/chat/conversations/store";
import {
  signConversationQueueMessage,
  verifySignedConversationQueueMessage,
} from "@/chat/task-execution/queue-signing";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { disconnectStateAdapter, getStateAdapter } from "@/chat/state/adapter";
import {
  CONVERSATION_ID,
  SLACK_DESTINATION,
  acquireConversationMutationLock,
  conversationQueueMessage,
  createConversationWorkQueueTestAdapter,
  deferred,
  delayIndexLockOnce,
  delayMutationLockUntil,
  inboundMessage,
  observeConversationMutationLock,
  runTestHeartbeat,
} from "../../fixtures/conversation-work";
import { readProxyProperty } from "../../fixtures/proxy-property";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

useAppContext();

const OTHER_SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C456",
} as const;
const CONVERSATION_WORK_STATE_KEY = `junior:conversation:v2:${CONVERSATION_ID}`;

function failingMetadataStore(): ConversationStore {
  return {
    createChild: vi.fn(),
    get: vi.fn(async () => undefined),
    getConversationIdByProviderConversation: vi.fn(async () => undefined),
    bindProviderConversation: vi.fn(),
    claimProviderConversation: vi.fn(),
    getDestinationVisibility: vi.fn(async () => undefined),
    recordDestinationVisibility: vi.fn(),
    getRunMetrics: vi.fn(async () => undefined),
    findSlackDestinationByName: vi.fn(async () => undefined),
    recordActivity: vi.fn(),
    recordExecution: vi.fn(async () => {
      throw new Error("metadata unavailable");
    }),
    failLostExecution: vi.fn(),
    listByActivity: vi.fn(async () => []),
  };
}

function metadataEventsStore(events: string[]): ConversationStore {
  return {
    createChild: vi.fn(),
    get: vi.fn(async () => undefined),
    getConversationIdByProviderConversation: vi.fn(async () => undefined),
    bindProviderConversation: vi.fn(),
    claimProviderConversation: vi.fn(),
    getDestinationVisibility: vi.fn(async () => undefined),
    recordDestinationVisibility: vi.fn(),
    getRunMetrics: vi.fn(async () => undefined),
    findSlackDestinationByName: vi.fn(async () => undefined),
    recordActivity: vi.fn(),
    recordExecution: vi.fn(async () => {
      events.push("metadata");
    }),
    failLostExecution: vi.fn(),
    listByActivity: vi.fn(async () => []),
  };
}

describe("conversation work execution", () => {
  beforeEach(async () => {
    await disconnectStateAdapter();
  });

  afterEach(async () => {
    await closeDb();
    await disconnectStateAdapter();
    vi.useRealTimers();
  });

  it("deletes a conversation mailbox and all index entries", async () => {
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await deleteConversationState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });

    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toBeUndefined();
    await expect(
      listActiveConversationIds({
        state: getAppContext().state,
      }),
    ).resolves.not.toContain(CONVERSATION_ID);
    await expect(
      listConversationsByActivity({
        state: getAppContext().state,
      }),
    ).resolves.not.toContainEqual(
      expect.objectContaining({ conversationId: CONVERSATION_ID }),
    );
    await expect(
      appendInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1"),
        nowMs: 2_000,
      }),
    ).resolves.toEqual({ status: "appended" });
  });

  it("stores inbound mailbox messages idempotently without duplicate queue attempts", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1"),
        nowMs: 2_000,
        queue,
      }),
    ).resolves.toMatchObject({ status: "appended", queueMessageId: "queue-1" });
    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1"),
        nowMs: 3_000,
        queue,
      }),
    ).resolves.toMatchObject({
      status: "duplicate",
    });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.execution.inboundMessageIds).toEqual(["m1"]);
    expect(state?.messages).toHaveLength(1);
    expect(state ? countPendingConversationMessages(state) : 0).toBe(1);
    expect(queue.sendAttempts()).toHaveLength(1);
    expect(queue.sentRecords()).toHaveLength(1);
  });

  it("surfaces SQL metadata failure after preserving the queue wake-up", async () => {
    const queue = createConversationWorkQueueTestAdapter();

    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        state: getAppContext().state,
        conversationStore: failingMetadataStore(),
        message: inboundMessage("m1"),
        nowMs: 2_000,
        queue,
      }),
    ).rejects.toThrow("metadata unavailable");

    const work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(work?.messages).toHaveLength(1);
    expect(queue.sentRecords()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: "m1",
      },
    ]);
  });

  it("sends queue wake-up before conversation metadata update", async () => {
    const events: string[] = [];
    const queue: ConversationWorkQueue = {
      send: vi.fn(async () => {
        events.push("queue");
        return { messageId: "queue-1" };
      }),
    };

    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        state: getAppContext().state,
        conversationStore: metadataEventsStore(events),
        message: inboundMessage("m1"),
        nowMs: 2_000,
        queue,
      }),
    ).resolves.toMatchObject({ status: "appended", queueMessageId: "queue-1" });

    expect(events).toEqual(["queue", "metadata"]);
  });

  it("does not overwrite malformed persisted conversation work", async () => {
    const state = getStateAdapter();
    await state.connect();
    const legacyMessage = {
      ...(inboundMessage("legacy") as Record<string, unknown>),
    };
    delete legacyMessage["destination"];
    const legacyWork = {
      schemaVersion: 2,
      conversationId: CONVERSATION_ID,
      createdAtMs: 1_000,
      destination: SLACK_DESTINATION,
      execution: {
        pendingMessages: [legacyMessage],
      },
      lastActivityAtMs: 1_000,
      updatedAtMs: 1_000,
    };
    await state.set(CONVERSATION_WORK_STATE_KEY, legacyWork);

    await expect(
      appendInboundMessage(getAppContext(), {
        message: inboundMessage("m2"),
        nowMs: 2_000,
        state,
      }),
    ).rejects.toThrow("Conversation record is invalid");

    await expect(state.get(CONVERSATION_WORK_STATE_KEY)).resolves.toEqual(
      legacyWork,
    );
  });

  it("rejects unknown mailbox delivery without dropping pending work", async () => {
    const state = getStateAdapter();
    await state.connect();
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("unknown-delivery"),
      nowMs: 1_000,
      state,
    });
    const raw = (await state.get(CONVERSATION_WORK_STATE_KEY)) as {
      execution: { pendingMessages: Array<Record<string, unknown>> };
    };
    raw.execution.pendingMessages[0]!["delivery"] = "future-mode";
    await state.set(CONVERSATION_WORK_STATE_KEY, raw);

    await expect(
      getConversationWorkState({ conversationId: CONVERSATION_ID, state }),
    ).rejects.toThrow(`Conversation record is invalid for ${CONVERSATION_ID}`);
    await expect(state.get(CONVERSATION_WORK_STATE_KEY)).resolves.toEqual(raw);
  });

  it("repairs duplicate inbound work when no queue marker was recorded", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1", { delivery: "defer" }),
      nowMs: 1_000,
    });

    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1"),
        nowMs: 62_000,
        queue,
      }),
    ).resolves.toMatchObject({
      status: "duplicate",
      queueMessageId: "queue-1",
    });

    expect(queue.sendAttempts()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `duplicate:${CONVERSATION_ID}:m1:62000`,
      },
    ]);
    expect(queue.sentRecords()).toEqual(queue.sendAttempts());
  });

  it("upgrades a still-pending twin payload that adds file attachments", async () => {
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    const twinWithFiles = inboundMessage("m1", {
      delivery: "interrupt",
      receivedAtMs: 2_000,
      input: {
        text: "message m1",
        authorId: "U123",
        attachments: [{ id: "F123" }],
        metadata: { platform: "slack", hasFiles: true },
      },
    });
    await expect(
      appendInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: twinWithFiles,
        nowMs: 2_000,
      }),
    ).resolves.toEqual({ status: "duplicate" });

    let work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(work?.messages).toEqual([
      expect.objectContaining({
        delivery: "interrupt",
        inboundMessageId: "m1",
        receivedAtMs: 1_100,
        input: expect.objectContaining({
          attachments: [{ id: "F123" }],
          metadata: { platform: "slack", hasFiles: true },
        }),
      }),
    ]);

    // A later attachment-less twin must not downgrade the stored payload.
    await expect(
      appendInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1"),
        nowMs: 3_000,
      }),
    ).resolves.toEqual({ status: "duplicate" });
    work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(work?.messages[0]?.input.attachments).toEqual([{ id: "F123" }]);
  });

  it("promotes duplicate mention metadata without dropping attachments", async () => {
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1", {
        delivery: "defer",
        input: {
          attachments: [{ id: "F123" }],
          authorId: "U123",
          metadata: { platform: "slack", route: "subscribed" },
          text: "message m1",
        },
      }),
      nowMs: 1_000,
    });
    await expect(
      appendInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1", {
          delivery: "interrupt",
          input: {
            authorId: "U123",
            metadata: { platform: "slack", route: "mention" },
            text: "message m1",
          },
        }),
        nowMs: 2_000,
      }),
    ).resolves.toEqual({ status: "duplicate" });

    const work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(work?.messages[0]).toMatchObject({
      delivery: "interrupt",
      input: {
        attachments: [{ id: "F123" }],
        metadata: { platform: "slack", route: "mention" },
      },
    });
  });

  it("retries transient conversation work index lock contention", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = delayIndexLockOnce(getStateAdapter());

    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        message: inboundMessage("m1"),
        nowMs: 2_000,
        queue,
        state,
      }),
    ).resolves.toMatchObject({ status: "appended", queueMessageId: "queue-1" });

    const work = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state,
    });
    expect(work?.messages).toHaveLength(1);
    expect(queue.sentRecords()).toHaveLength(1);
  });

  it("waits through same-conversation mutation lock contention", async () => {
    vi.useFakeTimers({ now: 1_000 });
    const queue = createConversationWorkQueueTestAdapter();
    const state = delayMutationLockUntil({
      conversationId: CONVERSATION_ID,
      readyAtMs: 3_500,
      state: getStateAdapter(),
    });

    const append = appendAndEnqueueInboundMessage(getAppContext(), {
      message: inboundMessage("m1"),
      nowMs: 2_000,
      queue,
      state,
    });

    await vi.advanceTimersByTimeAsync(2_500);
    await expect(append).resolves.toMatchObject({
      status: "appended",
      queueMessageId: "queue-1",
    });
    expect(queue.sentRecords()).toHaveLength(1);
  });

  it("recovers an expired lease after the mutation lock ttl elapses", async () => {
    vi.useFakeTimers({ now: 1_000 });
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();

    await requestConversationWork(getAppContext(), {
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      nowMs: 1_000,
      state,
    });
    const lease = await startConversationWork(getAppContext(), {
      conversationId: CONVERSATION_ID,
      nowMs: 1_000,
      state,
    });
    expect(lease.status).toBe("acquired");

    await vi.advanceTimersByTimeAsync(CONVERSATION_WORK_LEASE_TTL_MS + 1);

    const staleMutationLock = await acquireConversationMutationLock({
      conversationId: CONVERSATION_ID,
      state,
    });
    expect(staleMutationLock).not.toBeNull();

    const recoveryNowMs = Date.now() + 10_001;
    const recovery = recoverConversationWork(
      { ...getAppContext(), state },
      {
        nowMs: recoveryNowMs,
        queue,
      },
    );
    await vi.advanceTimersByTimeAsync(10_001);

    await expect(recovery).resolves.toEqual({
      expiredLeaseCount: 1,
      pendingCount: 0,
    });
    expect(queue.sentRecords()).toEqual([
      expect.objectContaining({
        conversationId: CONVERSATION_ID,
        idempotencyKey: `heartbeat:lease:${CONVERSATION_ID}:${recoveryNowMs}`,
      }),
    ]);

    const recovered = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state,
    });
    expect(recovered?.lease).toBeUndefined();
    expect(recovered?.needsRun).toBe(true);
  });

  it("repairs pending mailbox work when the initial queue send fails", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    queue.rejectSends();
    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1"),
        nowMs: 2_000,
        queue,
      }),
    ).rejects.toThrow("queue unavailable");

    queue.allowSends();
    await expect(
      recoverConversationWork(getAppContext(), {
        nowMs: 62_000,
        queue,
      }),
    ).resolves.toEqual({ expiredLeaseCount: 0, pendingCount: 1 });
    expect(queue.sentRecords()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `heartbeat:pending:${CONVERSATION_ID}:62000`,
      },
    ]);
  });

  it("keeps stale active conversation ids when the active index exceeds the activity feed cap", async () => {
    const state = getStateAdapter();
    await state.connect();
    const staleConversationId = "conversation-stale";
    await state.set(
      CONVERSATION_ACTIVE_INDEX_KEY,
      Array.from({ length: 10_000 }, (_, index) => ({
        conversationId: `newer-${index}`,
        score: 10_000 + index,
      })),
      60_000,
    );

    await requestConversationWork(getAppContext(), {
      conversationId: staleConversationId,
      destination: SLACK_DESTINATION,
      nowMs: 1_000,
      state,
    });

    const ids = await listActiveConversationIds({ state });
    expect(ids).toContain(staleConversationId);
    expect(ids).toHaveLength(10_001);

    await expect(
      listActiveConversationIds({
        staleBeforeMs: 1_000,
        state,
      }),
    ).resolves.toEqual([staleConversationId]);
  });

  it("normalizes malformed emulated conversation indexes", async () => {
    const state = getStateAdapter();
    await state.connect();
    await state.set(CONVERSATION_ACTIVE_INDEX_KEY, "not-an-index", 60_000);
    await state.set(CONVERSATION_BY_ACTIVITY_INDEX_KEY, "not-an-index", 60_000);

    await expect(listActiveConversationIds({ state })).resolves.toEqual([]);
    await expect(
      listConversationsByActivity({ state, limit: 10 }),
    ).resolves.toEqual([]);
  });

  it("keeps pending mailbox records in the active index after activity refresh", async () => {
    const state = getStateAdapter();
    await state.connect();
    const pendingMessage = inboundMessage("m1");
    await state.set(CONVERSATION_WORK_STATE_KEY, {
      schemaVersion: 2,
      conversationId: CONVERSATION_ID,
      createdAtMs: 1_000,
      destination: SLACK_DESTINATION,
      execution: {
        inboundMessageIds: [pendingMessage.inboundMessageId],
        pendingCount: 1,
        pendingMessages: [{ ...pendingMessage, publishExternally: true }],
        status: "pending",
        updatedAtMs: 1_000,
      },
      lastActivityAtMs: 1_000,
      updatedAtMs: 1_000,
    });

    await recordConversationActivity(getAppContext(), {
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      nowMs: 2_000,
      state,
    });

    await expect(listActiveConversationIds({ state })).resolves.toContain(
      CONVERSATION_ID,
    );
    await expect(
      getConversationWorkState({ conversationId: CONVERSATION_ID, state }),
    ).resolves.toMatchObject({
      needsRun: true,
      execution: {
        status: "pending",
      },
    });
  });

  it("rejects an idle execution that still has pending messages", async () => {
    const state = getStateAdapter();
    await state.connect();
    const pendingMessage = inboundMessage("m1");
    const stored = {
      schemaVersion: 2,
      conversationId: CONVERSATION_ID,
      createdAtMs: 1_000,
      destination: SLACK_DESTINATION,
      execution: {
        inboundMessageIds: [pendingMessage.inboundMessageId],
        pendingCount: 1,
        pendingMessages: [{ ...pendingMessage, publishExternally: true }],
        status: "idle",
        updatedAtMs: 1_000,
      },
      lastActivityAtMs: 1_000,
      updatedAtMs: 1_000,
    };
    await state.set(CONVERSATION_WORK_STATE_KEY, stored);

    await expect(
      recordConversationActivity(getAppContext(), {
        conversationId: CONVERSATION_ID,
        destination: SLACK_DESTINATION,
        nowMs: 2_000,
        state,
      }),
    ).rejects.toThrow("idle cannot have pending messages");
    await expect(state.get(CONVERSATION_WORK_STATE_KEY)).resolves.toEqual(
      stored,
    );
  });

  it("keeps failed execution metadata when pending mailbox work remains", async () => {
    const state = getStateAdapter();
    await state.connect();
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m1"),
      nowMs: 1_000,
      state,
    });

    // Seed the residue of a failed Run that still has mailbox work.
    const raw = (await state.get(CONVERSATION_WORK_STATE_KEY)) as {
      execution: { status: string; updatedAtMs: number };
    };
    raw.execution.status = "failed";
    raw.execution.updatedAtMs = 2_000;
    await state.set(CONVERSATION_WORK_STATE_KEY, raw);

    await expect(
      getConversationWorkState({ conversationId: CONVERSATION_ID, state }),
    ).resolves.toMatchObject({
      needsRun: true,
      execution: {
        status: "failed",
      },
    });
  });

  it("rejects pending messages with a different conversation destination", async () => {
    const state = getStateAdapter();
    await state.connect();
    const pendingMessage = inboundMessage("m1");
    await state.set(CONVERSATION_WORK_STATE_KEY, {
      schemaVersion: 2,
      conversationId: CONVERSATION_ID,
      createdAtMs: 1_000,
      destination: SLACK_DESTINATION,
      execution: {
        inboundMessageIds: ["m1"],
        pendingCount: 1,
        pendingMessages: [
          {
            ...pendingMessage,
            destination: OTHER_SLACK_DESTINATION,
            publishExternally: true,
          },
        ],
        status: "pending",
        updatedAtMs: 1_000,
      },
      lastActivityAtMs: 1_000,
      updatedAtMs: 1_000,
    });

    await expect(
      getConversationWorkState({ conversationId: CONVERSATION_ID, state }),
    ).rejects.toThrow(`Conversation record is invalid for ${CONVERSATION_ID}`);
  });

  it("keeps stored trace context and author Identity ids, and strips unknown trace keys through rewrites", async () => {
    const state = getStateAdapter();
    await state.connect();
    const traceContext = {
      sentryTrace: "0123456789abcdef0123456789abcdef-0123456789abcdef-1",
      baggage: "sentry-trace_id=0123456789abcdef0123456789abcdef",
    };
    await state.set(CONVERSATION_WORK_STATE_KEY, {
      schemaVersion: 2,
      conversationId: CONVERSATION_ID,
      createdAtMs: 1_000,
      destination: SLACK_DESTINATION,
      execution: {
        inboundMessageIds: ["m1", "m2", "m3"],
        pendingCount: 3,
        pendingMessages: [
          { ...inboundMessage("m1"), publishExternally: true },
          {
            ...inboundMessage("m2", {
              createdAtMs: 1_500,
              input: {
                text: "message m2",
                authorId: "U123",
                authorIdentityId: "identity-1",
              },
            }),
            publishExternally: true,
            traceContext,
          },
          {
            ...inboundMessage("m3", { createdAtMs: 1_600 }),
            publishExternally: true,
            traceContext: { ...traceContext, futureKey: "value" },
          },
        ],
        status: "pending",
        updatedAtMs: 1_000,
      },
      lastActivityAtMs: 1_000,
      updatedAtMs: 1_000,
    });

    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m4", { createdAtMs: 2_000 }),
      nowMs: 2_000,
      state,
    });

    const work = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state,
    });
    expect(work?.messages.map((message) => message.traceContext)).toEqual([
      undefined,
      traceContext,
      traceContext,
      undefined,
    ]);
    const stored = (await state.get(CONVERSATION_WORK_STATE_KEY)) as {
      execution: { pendingMessages: InboundMessage[] };
    };
    expect(
      stored.execution.pendingMessages.map((message) => message.traceContext),
    ).toEqual([undefined, traceContext, traceContext, undefined]);
    expect(
      work?.messages.map((message) => message.input.authorIdentityId),
    ).toEqual([undefined, "identity-1", undefined, undefined]);
    expect(
      stored.execution.pendingMessages.map(
        (message) => message.input.authorIdentityId,
      ),
    ).toEqual([undefined, "identity-1", undefined, undefined]);
  });

  it("drops malformed trace context and still processes the message", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    await state.set(CONVERSATION_WORK_STATE_KEY, {
      schemaVersion: 2,
      conversationId: CONVERSATION_ID,
      createdAtMs: 1_000,
      destination: SLACK_DESTINATION,
      execution: {
        inboundMessageIds: ["m1", "m2"],
        pendingCount: 2,
        pendingMessages: [
          {
            ...inboundMessage("m1"),
            publishExternally: true,
            traceContext: { baggage: "sentry-trace_id=abc" },
          },
          {
            ...inboundMessage("m2", { createdAtMs: 1_500 }),
            publishExternally: true,
            traceContext: "not-an-object",
          },
        ],
        status: "pending",
        updatedAtMs: 1_000,
      },
      lastActivityAtMs: 1_000,
      updatedAtMs: 1_000,
    });

    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m3", { createdAtMs: 2_000 }),
      nowMs: 2_000,
      state,
    });

    const stored = (await state.get(CONVERSATION_WORK_STATE_KEY)) as {
      execution: { pendingMessages: Array<Record<string, unknown>> };
    };
    for (const message of stored.execution.pendingMessages) {
      expect(message).not.toHaveProperty("traceContext");
    }

    const attempted: string[] = [];
    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          attempted.push(
            ...context.attempt.messages.map(
              (message) => message.inboundMessageId,
            ),
          );
          await context.attempt.ack();
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });
    expect(attempted).toEqual(["m1", "m2", "m3"]);
  });

  it("appends destinationless work onto a provider conversation", async () => {
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      appendInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: {
          ...inboundMessage("m2"),
          destination: undefined,
          source: "internal",
        },
        nowMs: 2_000,
      }),
    ).resolves.toMatchObject({ status: "appended" });

    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toMatchObject({
      destination: SLACK_DESTINATION,
      messages: [
        expect.objectContaining({ inboundMessageId: "m1" }),
        expect.objectContaining({
          inboundMessageId: "m2",
          source: "internal",
        }),
      ],
    });
  });

  it("defers duplicate queue nudges while a conversation lease is active", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const entered = deferred<void>();
    const finish = deferred<void>();
    let runs = 0;

    const first = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          runs += 1;
          await context.attempt.drain(async () => {});
          entered.resolve();
          await finish.promise;
          return { status: "completed" };
        },
      },
    );
    await entered.promise;

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async () => {
          runs += 1;
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "active" });
    expect(runs).toBe(1);
    expect(queue.sentRecords()).toMatchObject([
      {
        conversationId: CONVERSATION_ID,
        delayMs: CONVERSATION_WORK_DEFER_DELAY_MS,
      },
    ]);

    finish.resolve();
    await expect(first).resolves.toEqual({ status: "completed" });
  });

  it("wakes fresh inbound work after a consumed deferred nudge left a recent marker", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const entered = deferred<void>();
    const finish = deferred<void>();

    const first = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          await context.attempt.drain(async () => {});
          entered.resolve();
          await finish.promise;
          return { status: "completed" };
        },
      },
    );
    await entered.promise;

    currentNowMs = 2_000;
    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async () => ({ status: "completed" }),
      }),
    ).resolves.toEqual({ status: "active" });

    currentNowMs = 3_000;
    finish.resolve();
    await expect(first).resolves.toEqual({ status: "completed" });

    currentNowMs = 4_000;
    await expect(
      processConversationWork(getAppContext(), queue.takeMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async () => ({ status: "completed" }),
      }),
    ).resolves.toEqual({ status: "no_work" });

    queue.clearSentRecords();
    currentNowMs = 5_000;
    await expect(
      appendAndEnqueueInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m2", {
          createdAtMs: 5_000,
          receivedAtMs: 5_000,
        }),
        nowMs: currentNowMs,
        queue,
      }),
    ).resolves.toMatchObject({ status: "appended", queueMessageId: "queue-1" });

    expect(queue.sentRecords()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: "m2",
      },
    ]);
  });

  it("loads queue routing from persisted conversation work", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const records: EmittedLogRecord[] = [];
    const unregister = registerLogRecordSink((record) => records.push(record));
    const run = vi.fn(async (context) => {
      expect(context.destination).toEqual(SLACK_DESTINATION);
      await context.attempt.ack();
      return { status: "completed" as const };
    });
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    try {
      await expect(
        processConversationWork(getAppContext(), conversationQueueMessage(), {
          state: getAppContext().state,
          queue,
          run,
        }),
      ).resolves.toEqual({ status: "completed" });
    } finally {
      unregister();
    }

    expect(run).toHaveBeenCalledOnce();
    expect(
      records.find(
        (record) => record.eventName === "conversation.work.completed",
      )?.attributes,
    ).toMatchObject({
      "gen_ai.conversation.id": CONVERSATION_ID,
    });
    const work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(work).toMatchObject({ destination: SLACK_DESTINATION });
    expect(work?.lease).toBeUndefined();
  });

  it("rejects continuation requests that change a conversation destination", async () => {
    await requestConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      nowMs: 1_000,
    });
    const lease = await startConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      nowMs: 2_000,
    });
    expect(lease.status).toBe("acquired");
    if (lease.status !== "acquired") {
      return;
    }

    await expect(
      requestAnotherSlice(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        destination: OTHER_SLACK_DESTINATION,
        leaseToken: lease.leaseToken,
        nowMs: 3_000,
      }),
    ).rejects.toThrow("Conversation destination changed");
    await expect(
      requestAnotherSlice(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        destination: undefined,
        leaseToken: lease.leaseToken,
        nowMs: 3_500,
      }),
    ).resolves.toBe(true);
    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toMatchObject({
      destination: SLACK_DESTINATION,
    });
  });

  it("preserves a requested turn resume when completion races with new work", async () => {
    await requestConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      nowMs: 1_000,
    });
    const lease = await startConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      nowMs: 2_000,
    });
    expect(lease.status).toBe("acquired");
    if (lease.status !== "acquired") {
      return;
    }
    await requestAnotherSlice(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      leaseToken: lease.leaseToken,
      nowMs: 3_000,
    });

    await expect(
      completeConversationWork(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        leaseToken: lease.leaseToken,
        nowMs: 4_000,
      }),
    ).resolves.toBe("pending");
    const work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(work).toMatchObject({
      execution: {
        status: "paused",
      },
    });
    expect(work?.lease).toBeUndefined();
  });

  it("continues work requested while the lease is running", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    let runs = 0;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          runs += 1;
          await context.attempt.drain(async () => {});
          if (runs === 1) {
            currentNowMs = 2_000;
            await requestConversationWork(getAppContext(), {
              state: getAppContext().state,
              conversationId: context.conversationId,
              destination: context.destination,
              nowMs: currentNowMs,
            });
          }
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(runs).toBe(2);
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(false);
    expect(state ? countPendingConversationMessages(state) : 0).toBe(0);
    expect(queue.sentRecords()).toEqual([]);
  });

  it("does not enqueue a turn resume owned by the active lease", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    let runs = 0;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          runs += 1;
          await context.attempt.drain(async () => {});
          if (runs === 1) {
            currentNowMs = 2_000;
            await wakePausedTurn(
              getAppContext(),
              {
                conversationId: context.conversationId,
                destination: context.destination ?? SLACK_DESTINATION,
                expectedVersion: 2,
                turnId: "turn-1",
              },
              { queue, nowMs: currentNowMs },
            );
          }
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(runs).toBe(2);
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(false);
    expect(state?.lastEnqueuedAtMs).toBeUndefined();
    expect(queue.sentRecords()).toEqual([]);
  });

  it("runs a resumed turn and mailbox delivery under the same lease", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    let runs = 0;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          runs += 1;
          await context.attempt.drain(async () => {});
          if (runs === 1) {
            currentNowMs = 2_000;
            await wakePausedTurn(
              getAppContext(),
              {
                conversationId: context.conversationId,
                destination: context.destination ?? SLACK_DESTINATION,
                expectedVersion: 2,
                turnId: "turn-1",
              },
              { queue, nowMs: currentNowMs },
            );
            await appendInboundMessage(getAppContext(), {
              state: getAppContext().state,
              message: inboundMessage("m2", {
                createdAtMs: 2_100,
                receivedAtMs: 2_100,
              }),
              nowMs: 2_100,
            });
          }
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(runs).toBe(3);
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(false);
    expect(state?.messages).toEqual([]);
    expect(queue.sentRecords()).toEqual([]);
  });

  it("keeps publishExternally out of worker input", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const attempts: string[][] = [];
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1", { delivery: "defer" }),
      nowMs: 1_000,
    });
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m2", {
        createdAtMs: 2_000,
        destination: undefined,
        delivery: "defer",
        receivedAtMs: 2_000,
        source: "web",
      }),
      nowMs: 2_000,
    });
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m3", {
        createdAtMs: 3_000,
        delivery: "defer",
        receivedAtMs: 3_000,
        source: "plugin",
      }),
      nowMs: 3_000,
    });

    const state = getStateAdapter();
    const stored = (await state.get(CONVERSATION_WORK_STATE_KEY)) as {
      execution: { pendingMessages: Array<Record<string, unknown>> };
    };
    expect(stored.execution.pendingMessages).toEqual([
      expect.objectContaining({ publishExternally: true }),
      expect.objectContaining({ publishExternally: false }),
      expect.objectContaining({ publishExternally: true }),
    ]);

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          attempts.push(
            context.attempt.messages.map((message) => message.inboundMessageId),
          );
          expect(context.attempt.messages[0]).not.toHaveProperty(
            "publishExternally",
          );
          await context.attempt.ack();
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    expect(attempts).toEqual([["m1"], ["m2"], ["m3"]]);
  });

  it("resumes a paused turn before defer delivery after requeue", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    const attempts: string[][] = [];
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        softYieldAfterMs: 1_000,
        run: async (context) => {
          attempts.push(
            context.attempt.messages.map((message) => message.inboundMessageId),
          );
          await context.attempt.ack();
          currentNowMs = 2_000;
          await wakePausedTurn(
            getAppContext(),
            {
              conversationId: context.conversationId,
              destination: context.destination ?? SLACK_DESTINATION,
              expectedVersion: 2,
              turnId: "turn-1",
            },
            { queue, nowMs: currentNowMs },
          );
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "yielded" });

    currentNowMs = 2_100;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m2", {
        createdAtMs: currentNowMs,
        delivery: "defer",
        receivedAtMs: currentNowMs,
      }),
      nowMs: currentNowMs,
    });

    currentNowMs = 3_000;
    await expect(
      processConversationWork(getAppContext(), queue.takeMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          attempts.push(
            context.attempt.messages.map((message) => message.inboundMessageId),
          );
          await context.attempt.ack();
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    expect(attempts).toEqual([["m1"], [], ["m2"]]);
  });

  it("uses fresh queue idempotency keys for repeated worker requeues", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await requestConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      nowMs: currentNowMs,
    });

    async function runSlice(nowMs: number): Promise<void> {
      currentNowMs = nowMs;
      await expect(
        processConversationWork(getAppContext(), conversationQueueMessage(), {
          state: getAppContext().state,
          nowMs: () => currentNowMs,
          queue,
          run: async () => ({ status: "yielded" }),
        }),
      ).resolves.toEqual({ status: "yielded" });
    }

    await runSlice(2_000);
    await runSlice(63_000);

    expect(queue.sentRecords().map((send) => send.idempotencyKey)).toEqual([
      `yield:${CONVERSATION_ID}:2000`,
      `yield:${CONVERSATION_ID}:63000`,
    ]);
  });

  it("acknowledges failed worker runs after one nudge instead of a queue retry", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await requestConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      nowMs: currentNowMs,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async () => {
          currentNowMs = 2_000;
          throw new Error("runner failed");
        },
      }),
    ).resolves.toEqual({ status: "failed" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(true);
    expect(state?.lastEnqueuedAtMs).toBe(2_000);
    expect(queue.sentRecords()).toMatchObject([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `error:${CONVERSATION_ID}:2000`,
      },
    ]);
  });

  it("queues recovery when a resumed run fails", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          await context.attempt.drain(async () => {});
          currentNowMs = 2_000;
          await wakePausedTurn(
            getAppContext(),
            {
              conversationId: context.conversationId,
              destination: context.destination ?? SLACK_DESTINATION,
              expectedVersion: 2,
              turnId: "turn-1",
            },
            { queue, nowMs: currentNowMs },
          );
          throw new Error("runner failed");
        },
      }),
    ).resolves.toEqual({ status: "failed" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(true);
    expect(state?.lastEnqueuedAtMs).toBe(2_000);
    expect(queue.sentRecords()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `error:${CONVERSATION_ID}:2000`,
      },
    ]);
  });

  it("dead-letters a message that exceeds the delivery attempt limit", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    // Deterministic pre-ack failure: the runner returns without durably
    // handling the attempted message, which requeued forever before
    // attempts were bounded.
    const runSlice = () =>
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async () => ({ status: "completed" }),
      });

    for (
      let attempt = 1;
      attempt < CONVERSATION_WORK_MAX_DELIVERY_ATTEMPTS;
      attempt += 1
    ) {
      currentNowMs = attempt * 1_000;
      await expect(runSlice()).resolves.toEqual({
        status: "pending_requeued",
      });
      const state = await getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      });
      expect(state?.messages).toEqual([
        expect.objectContaining({
          inboundMessageId: "m1",
          attemptCount: attempt,
        }),
      ]);
    }

    queue.clearSentRecords();
    currentNowMs = 9_000;
    await expect(runSlice()).resolves.toEqual({ status: "failed" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.execution.lastProgressAtMs).toBeUndefined();
    expect(state?.messages).toEqual([]);
    expect(state?.execution.inboundMessageIds).toEqual(["m1"]);
    expect(state?.execution.status).toBe("failed");
    expect(state?.needsRun).toBe(false);
    expect(state?.lease).toBeUndefined();
    expect(queue.sentRecords()).toEqual([]);
    await expect(
      listActiveConversationIds({
        state: getAppContext().state,
      }),
    ).resolves.toEqual([]);

    // Source retries of the consumed message stay duplicates.
    await expect(
      appendInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage("m1"),
        nowMs: 10_000,
      }),
    ).resolves.toEqual({ status: "duplicate" });
    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toMatchObject({ messages: [] });
  });

  it("acknowledges deliveries for conversation records that fail validation as rejected", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    await state.set(CONVERSATION_WORK_STATE_KEY, {
      schemaVersion: 2,
      conversationId: CONVERSATION_ID,
      createdAtMs: 1_000,
      destination: SLACK_DESTINATION,
      execution: { status: "bogus" },
      lastActivityAtMs: 1_000,
      updatedAtMs: 1_000,
    });
    const run = vi.fn(async () => ({ status: "completed" as const }));

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        queue,
        run,
        state,
      }),
    ).rejects.toMatchObject({
      name: "ConversationQueueMessageRejectedError",
      reason: "invalid_record",
      conversationId: CONVERSATION_ID,
    });

    expect(run).not.toHaveBeenCalled();
    expect(queue.sendAttempts()).toEqual([]);
  });

  it("releases and requeues runnable work when the runner reports lost lease", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async () => {
          currentNowMs = 2_000;
          return { status: "lost_lease" };
        },
      }),
    ).resolves.toEqual({ status: "lost_lease" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(true);
    expect(state ? countPendingConversationMessages(state) : 0).toBe(1);
    expect(state?.lastEnqueuedAtMs).toBe(2_000);
    expect(queue.sentRecords()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `lost_lease:${CONVERSATION_ID}:2000`,
      },
    ]);
  });

  it("stops conversation work after repeated lost-lease retries", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    const beforeWorkStops = vi.fn(async () => {});
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      currentNowMs = attempt * 1_000;
      await expect(
        processConversationWork(getAppContext(), conversationQueueMessage(), {
          state: getAppContext().state,
          beforeWorkStops,
          nowMs: () => currentNowMs,
          queue,
          run: async () => ({ status: "lost_lease" }),
        }),
      ).resolves.toEqual({ status: "lost_lease" });
    }

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.execution.status).toBe("failed");
    expect(state?.execution.retryCount).toBe(5);
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(false);
    expect(state ? countPendingConversationMessages(state) : 0).toBe(0);
    expect(queue.sentRecords()).toHaveLength(4);
    // The owner of the work ends what it owns, such as a dispatch.
    expect(beforeWorkStops).toHaveBeenCalledOnce();
    expect(beforeWorkStops).toHaveBeenCalledWith(CONVERSATION_ID, ["m1"]);
  });

  it("drains pending messages and completes the leased conversation", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const injected: InboundMessage[][] = [];

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          injected.push(await context.attempt.drain(async () => {}));
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    expect(injected).toEqual([
      [expect.objectContaining({ inboundMessageId: "m1" })],
    ]);
    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(false);
    expect(state ? countPendingConversationMessages(state) : 0).toBe(0);
  });

  it("keeps unacknowledged drained messages pending for a later slice", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m2", {
        createdAtMs: 2_000,
        receivedAtMs: 2_100,
      }),
      nowMs: 2_100,
    });
    const injected: string[][] = [];

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        softYieldAfterMs: 1_000,
        run: async (context) => {
          await context.attempt.drain(async (messages) => {
            injected.push(messages.map((message) => message.inboundMessageId));
            return ["m1"];
          });
          currentNowMs = 2_001;
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "pending_requeued" });

    expect(injected).toEqual([["m1", "m2"]]);
    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.needsRun).toBe(true);
    expect(state?.messages.map((message) => message.inboundMessageId)).toEqual([
      "m2",
    ]);
  });

  it("drains interrupt delivery while defer delivery stays queued", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m2", {
        createdAtMs: 2_000,
        delivery: "defer",
        receivedAtMs: 2_100,
      }),
      nowMs: 2_100,
    });
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m3", {
        createdAtMs: 3_000,
        delivery: "defer",
        input: { authorId: "dashboard:reader", text: "steer me" },
        receivedAtMs: 3_100,
        source: "web",
      }),
      nowMs: 3_100,
    });
    // Each entry is the run number and the ids that run drained.
    const drained: string[] = [];
    let runs = 0;
    const drain = (context: ConversationWorkerContext) =>
      context.attempt.drain(async (messages) => {
        const ids = messages.map((message) => message.inboundMessageId);
        drained.push(`${runs}:${ids.join(",")}`);
        return ids;
      });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          runs += 1;
          await drain(context);
          // A queued message steered after the attempt started joins it.
          await steerWebPendingMessages({
            state: getAppContext().state,
            authorIds: ["dashboard:reader"],
            conversationId: CONVERSATION_ID,
            inboundMessageIds: ["m3"],
          });
          await drain(context);
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "pending_requeued" });

    expect(drained).toEqual(["1:m1", "1:m3"]);
    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.messages).toEqual([
      expect.objectContaining({
        inboundMessageId: "m2",
        delivery: "defer",
      }),
    ]);
  });

  it("gives each message with no known author its own attempt", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    for (const id of ["n1", "n2"]) {
      await appendInboundMessage(getAppContext(), {
        state: getAppContext().state,
        message: inboundMessage(id, { input: { text: id } }),
        nowMs: 1_000,
      });
    }
    const attempts: string[][] = [];
    await processConversationWork(getAppContext(), conversationQueueMessage(), {
      state: getAppContext().state,
      queue,
      run: async (context) => {
        attempts.push(
          context.attempt.messages.map((message) => message.inboundMessageId),
        );
        await context.attempt.ack();
        return { status: "completed" };
      },
    });

    // Neither message can show that it has the other's Actor.
    expect(attempts).toEqual([["n1"], ["n2"]]);
  });

  it("resumes a yielded Turn before newly steered or sent web messages", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const webMessage = (id: string, authorId: string) =>
      inboundMessage(id, {
        delivery: "defer",
        input: { authorId, text: id },
        source: "web",
      });
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: webMessage("a1", "dashboard:a"),
      nowMs: 1_000,
    });
    const attempts: string[][] = [];
    await processConversationWork(getAppContext(), conversationQueueMessage(), {
      state: getAppContext().state,
      queue,
      run: async (context) => {
        attempts.push(
          context.attempt.messages.map((message) => message.inboundMessageId),
        );
        await context.attempt.ack();
        await appendInboundMessage(getAppContext(), {
          state: getAppContext().state,
          message: webMessage("b1", "dashboard:b"),
        });
        await steerWebPendingMessages({
          state: getAppContext().state,
          authorIds: ["dashboard:b"],
          conversationId: CONVERSATION_ID,
          inboundMessageIds: ["b1"],
        });
        return { status: "yielded" };
      },
    });
    // A dashboard send arrives as an interrupt after the Turn yields.
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("b2", {
        delivery: "interrupt",
        input: { authorId: "dashboard:b", text: "b2" },
        source: "web",
      }),
    });

    await processConversationWork(getAppContext(), conversationQueueMessage(), {
      state: getAppContext().state,
      queue,
      run: async (context) => {
        attempts.push(
          context.attempt.messages.map((message) => message.inboundMessageId),
        );
        await context.attempt.ack();
        return { status: "completed" };
      },
    });

    // A second Turn must not start while the first waits to resume.
    expect(attempts).toEqual([["a1"], [], ["b1", "b2"]]);
  });

  it("does not rewrite mailbox state for an empty drain result", async () => {
    const events: string[] = [];
    const conversationStore = metadataEventsStore(events);
    const state = getStateAdapter();
    await state.connect();
    await appendInboundMessage(getAppContext(), {
      conversationStore,
      message: inboundMessage("m1"),
      nowMs: 1_000,
      state,
    });
    const lease = await startConversationWork(getAppContext(), {
      conversationId: CONVERSATION_ID,
      conversationStore,
      nowMs: 2_000,
      state,
    });
    expect(lease.status).toBe("acquired");
    if (lease.status !== "acquired") {
      throw new Error("Expected conversation work lease");
    }
    await appendInboundMessage(getAppContext(), {
      conversationStore,
      message: inboundMessage("m2", {
        createdAtMs: 2_100,
        delivery: "defer",
        receivedAtMs: 2_100,
      }),
      nowMs: 2_100,
      state,
    });
    const before = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state,
    });
    const metadataCount = events.length;

    await expect(
      drainConversationMailbox(getAppContext(), {
        conversationId: CONVERSATION_ID,
        conversationStore,
        handle: async () => [],
        leaseToken: lease.leaseToken,
        nowMs: 3_000,
        state,
      }),
    ).resolves.toEqual([]);

    const after = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state,
    });
    expect(after?.execution.updatedAtMs).toBe(before?.execution.updatedAtMs);
    expect(events).toHaveLength(metadataCount);
  });

  it("rejects mailbox acknowledgements outside the pending set", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    let drainError: unknown;
    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          try {
            await context.attempt.drain(async () => ["different-message"]);
          } catch (error) {
            drainError = error;
            throw error;
          }
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "failed" });

    expect(String(drainError)).toContain(
      "Conversation mailbox drain result is not pending for",
    );

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.messages.map((message) => message.inboundMessageId)).toEqual([
      "m1",
    ]);
  });

  it("does not block new mailbox appends while injection is in progress", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    const observed = observeConversationMutationLock({
      conversationId: CONVERSATION_ID,
      state: getStateAdapter(),
    });
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m1"),
      nowMs: 1_000,
      state: observed.state,
    });
    const injectionStarted = deferred<void>();
    const finishInjection = deferred<void>();

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        nowMs: () => currentNowMs,
        queue,
        softYieldAfterMs: 1_000,
        state: observed.state,
        run: async (context) => {
          const drain = context.attempt.drain(async () => {
            expect(observed.isHeld()).toBe(false);
            injectionStarted.resolve();
            await finishInjection.promise;
          });
          await injectionStarted.promise;

          const append = appendInboundMessage(getAppContext(), {
            message: inboundMessage("m2", {
              createdAtMs: 2_000,
              receivedAtMs: 2_100,
            }),
            nowMs: 2_100,
            state: observed.state,
          });

          finishInjection.resolve();
          await drain;
          await append;
          currentNowMs = 2_001;
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "pending_requeued" });

    const state = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state: observed.state,
    });
    expect(state?.needsRun).toBe(true);
    expect(state ? countPendingConversationMessages(state) : 0).toBe(1);
    expect(state?.messages.map((message) => message.inboundMessageId)).toEqual([
      "m2",
    ]);
  });

  it("extends the lease with worker check-ins during long execution", async () => {
    vi.useFakeTimers({ now: 1_000 });
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const entered = deferred<void>();
    const finish = deferred<void>();

    const running = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        state: getAppContext().state,
        checkInIntervalMs: 15_000,
        queue,
        run: async (context) => {
          await context.attempt.drain(async () => {});
          entered.resolve();
          await finish.promise;
          return { status: "completed" };
        },
      },
    );
    await entered.promise;
    const before = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });

    await vi.advanceTimersByTimeAsync(15_000);
    const after = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });

    expect(before?.lease?.leaseExpiresAtMs).toBe(
      1_000 + CONVERSATION_WORK_LEASE_TTL_MS,
    );
    expect(after?.lease?.leaseExpiresAtMs).toBe(
      16_000 + CONVERSATION_WORK_LEASE_TTL_MS,
    );

    finish.resolve();
    await expect(running).resolves.toEqual({ status: "completed" });
  });

  it("observes a remote stop and removes older human mailbox work", async () => {
    vi.useFakeTimers({ now: 1_000 });
    let currentNowMs = 1_000;
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    const workerGetKeys: string[] = [];
    const workerState = new Proxy(state, {
      get(target, prop) {
        if (prop === "get") {
          return async (key: string) => {
            workerGetKeys.push(key);
            return target.get(key);
          };
        }
        const value = readProxyProperty(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as StateAdapter;
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m1"),
      nowMs: 1_000,
      state,
    });
    const entered = deferred<void>();
    const stopObserved = deferred<void>();
    const finishRun = deferred<void>();

    const running = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        nowMs: () => currentNowMs,
        queue,
        softYieldAfterMs: 1_000,
        state: workerState,
        run: async (context) => {
          await context.attempt.ack();
          const signal = context.stopSignal?.();
          if (!signal) throw new Error("Expected a Conversation stop signal");
          if (signal.aborted) {
            stopObserved.resolve();
          } else {
            signal.addEventListener("abort", () => stopObserved.resolve(), {
              once: true,
            });
          }
          entered.resolve();
          await stopObserved.promise;
          await finishRun.promise;
          return { status: "completed" };
        },
      },
    );

    await entered.promise;
    const conversationReadsBeforeStop = workerGetKeys.filter(
      (key) => key === CONVERSATION_WORK_STATE_KEY,
    ).length;
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m2", {
        createdAtMs: 1_500,
        receivedAtMs: 1_500,
      }),
      nowMs: 1_500,
      state,
    });

    await expect(
      stopConversationWork(getAppContext(), {
        conversationId: CONVERSATION_ID,
        nowMs: 2_000,
        state,
      }),
    ).resolves.toMatchObject({ status: "requested" });
    await vi.advanceTimersByTimeAsync(500);
    await stopObserved.promise;
    expect(
      workerGetKeys.filter((key) => key === CONVERSATION_WORK_STATE_KEY),
    ).toHaveLength(conversationReadsBeforeStop);
    expect(
      workerGetKeys.includes(`junior:conversation:v2:stop:${CONVERSATION_ID}`),
    ).toBe(true);

    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m3", {
        // The append happens after the stop. Equal timestamps must not make
        // this later message part of the stop request.
        createdAtMs: 2_000,
        receivedAtMs: 2_000,
      }),
      nowMs: 2_000,
      state,
    });
    currentNowMs = 2_000;
    finishRun.resolve();

    await expect(running).resolves.toEqual({ status: "pending_requeued" });
    await expect(
      getConversationWorkState({ conversationId: CONVERSATION_ID, state }),
    ).resolves.toMatchObject({
      messages: [expect.objectContaining({ inboundMessageId: "m3" })],
    });
  });

  it("does not apply a stale stop marker to a new run", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const entered = deferred<void>();
    const finish = deferred<void>();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    const first = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          await context.attempt.ack();
          entered.resolve();
          await finish.promise;
          return { status: "completed" };
        },
      },
    );
    await entered.promise;
    await expect(
      stopConversationWork(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        nowMs: 2_000,
      }),
    ).resolves.toMatchObject({ status: "requested" });
    finish.resolve();
    await expect(first).resolves.toEqual({ status: "completed" });

    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m2", {
        createdAtMs: 3_000,
        receivedAtMs: 3_000,
      }),
      nowMs: 3_000,
    });
    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          const signal = context.stopSignal?.();
          if (!signal) throw new Error("Expected a Conversation stop signal");
          expect(signal.aborted).toBe(false);
          await context.attempt.ack();
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });
  });

  it("resumes a paused Turn when its stop missed the live poll", async () => {
    vi.useFakeTimers({ now: 1_000 });
    let currentNowMs = 1_000;
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const entered = deferred<void>();
    const finish = deferred<void>();

    const running = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          await context.attempt.ack();
          const signal = context.stopSignal?.();
          if (!signal) throw new Error("Expected a Conversation stop signal");
          expect(signal.aborted).toBe(false);
          entered.resolve();
          await finish.promise;
          return { status: "paused" };
        },
      },
    );

    await entered.promise;
    currentNowMs = 2_000;
    await expect(
      stopConversationWork(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        nowMs: currentNowMs,
      }),
    ).resolves.toMatchObject({ status: "requested" });
    finish.resolve();

    await expect(running).resolves.toEqual({ status: "pending_requeued" });
    const paused = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(paused?.execution.status).toBe("paused");
    await expect(
      hasConversationStop({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        runId: paused!.execution.runId!,
      }),
    ).resolves.toBe(true);

    await expect(
      processConversationWork(getAppContext(), queue.takeMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        run: async (context) => {
          const signal = context.stopSignal?.();
          if (!signal) throw new Error("Expected a Conversation stop signal");
          expect(signal.aborted).toBe(true);
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });
    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toMatchObject({
      execution: { status: "idle" },
    });
  });

  it("resumes a stop written after the adapter returns", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    const completionBlocked = deferred<void>();
    const releaseCompletion = deferred<void>();
    const mutationLockKey = `junior:conversation:v2:mutation:${CONVERSATION_ID}`;
    let holdCompletion = false;
    const workerState = new Proxy(state, {
      get(target, prop) {
        if (prop === "acquireLock") {
          return async (key: string, ttlMs: number) => {
            if (holdCompletion && key === mutationLockKey) {
              holdCompletion = false;
              completionBlocked.resolve();
              await releaseCompletion.promise;
            }
            return target.acquireLock(key, ttlMs);
          };
        }
        const value = readProxyProperty(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as StateAdapter;

    await requestConversationWork(getAppContext(), {
      conversationId: CONVERSATION_ID,
      destination: SLACK_DESTINATION,
      nowMs: 1_000,
      state,
    });
    const running = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        queue,
        state: workerState,
        run: async (context) => {
          const signal = context.stopSignal?.();
          if (!signal) throw new Error("Expected a Conversation stop signal");
          expect(signal.aborted).toBe(false);
          holdCompletion = true;
          return { status: "completed" };
        },
      },
    );

    await completionBlocked.promise;
    await expect(
      stopConversationWork(getAppContext(), {
        conversationId: CONVERSATION_ID,
        nowMs: 2_000,
        state,
      }),
    ).resolves.toMatchObject({ status: "requested" });
    releaseCompletion.resolve();

    await expect(running).resolves.toEqual({ status: "pending_requeued" });
    const paused = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state,
    });
    expect(paused?.execution.status).toBe("paused");
    await expect(
      hasConversationStop({
        conversationId: CONVERSATION_ID,
        runId: paused!.execution.runId!,
        state,
      }),
    ).resolves.toBe(true);

    await expect(
      processConversationWork(getAppContext(), queue.takeMessage(), {
        queue,
        state: workerState,
        run: async (context) => {
          const signal = context.stopSignal?.();
          if (!signal) throw new Error("Expected a Conversation stop signal");
          expect(signal.aborted).toBe(true);
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });
    await expect(
      getConversationWorkState({ conversationId: CONVERSATION_ID, state }),
    ).resolves.toMatchObject({
      execution: { status: "idle" },
    });
  });

  it("reports lost lease after periodic check-in loses ownership", async () => {
    vi.useFakeTimers({ now: 1_000 });
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const entered = deferred<{
      shouldYield: () => boolean;
    }>();
    const finish = deferred<void>();

    const running = processConversationWork(
      getAppContext(),
      conversationQueueMessage(),
      {
        state: getAppContext().state,
        checkInIntervalMs: 15_000,
        queue,
        run: async (context) => {
          await context.attempt.drain(async () => {});
          entered.resolve({
            shouldYield: context.shouldYield,
          });
          await finish.promise;
          return { status: context.shouldYield() ? "yielded" : "completed" };
        },
      },
    );
    const runningContext = await entered.promise;
    const leased = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    const leaseToken = leased?.execution.lease?.token;
    expect(leaseToken).toBeDefined();

    await releaseConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      leaseToken: leaseToken!,
      nowMs: 2_000,
    });
    await vi.advanceTimersByTimeAsync(15_000);

    expect(runningContext.shouldYield()).toBe(true);
    finish.resolve();
    await expect(running).resolves.toEqual({ status: "lost_lease" });
  });

  it("requeues an expired conversation lease from heartbeat", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    await expect(
      startConversationWork(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        nowMs: 2_000,
      }),
    ).resolves.toMatchObject({ status: "acquired" });

    await expect(
      recoverConversationWork(getAppContext(), {
        nowMs: 2_000 + CONVERSATION_WORK_LEASE_TTL_MS,
        queue,
      }),
    ).resolves.toEqual({ expiredLeaseCount: 1, pendingCount: 0 });
    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(true);
    expect(queue.sentRecords()).toMatchObject([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `heartbeat:lease:${CONVERSATION_ID}:92000`,
      },
    ]);
  });

  it("stops heartbeat recovery after repeated lease expirations", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    for (let retry = 1; retry <= CONVERSATION_WORK_MAX_RETRIES; retry += 1) {
      const acquiredAtMs = retry * 100_000;
      await expect(
        startConversationWork(getAppContext(), {
          state: getAppContext().state,
          conversationId: CONVERSATION_ID,
          nowMs: acquiredAtMs,
        }),
      ).resolves.toMatchObject({ status: "acquired" });
      await recoverConversationWork(getAppContext(), {
        nowMs: acquiredAtMs + CONVERSATION_WORK_LEASE_TTL_MS,
        queue,
      });
      queue.clearSentRecords();
    }

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.execution.status).toBe("failed");
    expect(state?.execution.retryCount).toBe(CONVERSATION_WORK_MAX_RETRIES);
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(false);
    expect(state?.messages).toEqual([]);
  });

  it("does not reset retries when new input arrives", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    await processConversationWork(getAppContext(), conversationQueueMessage(), {
      state: getAppContext().state,
      nowMs: () => 2_000,
      queue,
      run: async () => ({ status: "lost_lease" }),
    });

    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m2"),
      nowMs: 3_000,
    });

    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toMatchObject({
      execution: { retryCount: 1 },
    });
  });

  it("prioritizes turn recovery after an execution lease expires", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const lease = await startConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      nowMs: 2_000,
    });
    expect(lease.status).toBe("acquired");
    if (lease.status !== "acquired") {
      return;
    }
    await ackMessages(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      inboundMessageIds: ["m1"],
      leaseToken: lease.leaseToken,
      nowMs: 3_000,
    });

    await expect(
      recoverConversationWork(getAppContext(), {
        nowMs: 2_000 + CONVERSATION_WORK_LEASE_TTL_MS,
        queue,
      }),
    ).resolves.toEqual({ expiredLeaseCount: 1, pendingCount: 0 });
    await expect(
      getConversationWorkState({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
      }),
    ).resolves.toMatchObject({
      execution: {
        status: "paused",
      },
    });
    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async () => ({ status: "completed" }),
      }),
    ).resolves.toEqual({ status: "completed" });
  });

  it("requeues pending mailbox work with no recent queue marker", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      recoverConversationWork(getAppContext(), {
        nowMs: 62_000,
        queue,
      }),
    ).resolves.toEqual({ expiredLeaseCount: 0, pendingCount: 1 });
    expect(queue.sentRecords()).toHaveLength(1);
  });

  it("prunes a failed conversation from the active index without a wake", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m1"),
      nowMs: 1_000,
      state,
    });
    // A failed Run that left its active index entry behind.
    const raw = (await state.get(CONVERSATION_WORK_STATE_KEY)) as {
      execution: Record<string, unknown>;
    };
    raw.execution = {
      ...raw.execution,
      pendingCount: 0,
      pendingMessages: [],
      status: "failed",
    };
    await state.set(CONVERSATION_WORK_STATE_KEY, raw);

    await expect(
      recoverConversationWork(
        { ...getAppContext(), state },
        { nowMs: 62_000, queue },
      ),
    ).resolves.toEqual({ expiredLeaseCount: 0, pendingCount: 0 });

    expect(queue.sentRecords()).toEqual([]);
    await expect(listActiveConversationIds({ state })).resolves.not.toContain(
      CONVERSATION_ID,
    );
  });

  it("uses fresh queue idempotency keys for repeated heartbeat recovery", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      recoverConversationWork(getAppContext(), {
        nowMs: 62_000,
        queue,
      }),
    ).resolves.toEqual({ expiredLeaseCount: 0, pendingCount: 1 });
    await expect(
      recoverConversationWork(getAppContext(), {
        nowMs: 122_001,
        queue,
      }),
    ).resolves.toEqual({ expiredLeaseCount: 0, pendingCount: 1 });

    expect(queue.sentRecords().map((send) => send.idempotencyKey)).toEqual([
      `heartbeat:pending:${CONVERSATION_ID}:62000`,
      `heartbeat:pending:${CONVERSATION_ID}:122001`,
    ]);
  });

  it("removes unreadable conversation records from the active index and repairs the rest", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const state = getStateAdapter();
    await state.connect();
    const unreadableConversationId = "slack:C123:9999.0001";

    await requestConversationWork(getAppContext(), {
      conversationId: unreadableConversationId,
      destination: SLACK_DESTINATION,
      nowMs: 500,
      state,
    });
    await state.set(`junior:conversation:v2:${unreadableConversationId}`, {
      schemaVersion: 2,
      conversationId: unreadableConversationId,
      createdAtMs: 500,
      destination: SLACK_DESTINATION,
      execution: { status: "bogus" },
      lastActivityAtMs: 500,
      updatedAtMs: 500,
    });
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m1"),
      nowMs: 1_000,
      state,
    });

    await expect(
      recoverConversationWork(
        { ...getAppContext(), state },
        { nowMs: 62_000, queue },
      ),
    ).resolves.toEqual({ expiredLeaseCount: 0, pendingCount: 1 });

    expect(queue.sentRecords()).toEqual([
      expect.objectContaining({ conversationId: CONVERSATION_ID }),
    ]);
    const activeIds = await listActiveConversationIds({
      state,
    });
    expect(activeIds).not.toContain(unreadableConversationId);
    expect(activeIds).toContain(CONVERSATION_ID);
  });

  it("refuses a stale conversation write after the mutation lock is lost", async () => {
    const state = getStateAdapter();
    await state.connect();
    await appendInboundMessage(getAppContext(), {
      message: inboundMessage("m1"),
      nowMs: 1_000,
      state,
    });

    let stealLockOnNextRead = false;
    const proxied = new Proxy(state, {
      get(target, prop) {
        if (prop === "get") {
          return async (key: string) => {
            const value = await target.get(key);
            if (stealLockOnNextRead && key === CONVERSATION_WORK_STATE_KEY) {
              stealLockOnNextRead = false;
              await target.forceReleaseLock(
                `junior:conversation:v2:mutation:${CONVERSATION_ID}`,
              );
            }
            return value;
          };
        }
        const value = readProxyProperty(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as StateAdapter;

    stealLockOnNextRead = true;
    await expect(
      appendInboundMessage(getAppContext(), {
        message: inboundMessage("m2", {
          createdAtMs: 2_000,
          receivedAtMs: 2_100,
        }),
        nowMs: 2_000,
        state: proxied,
      }),
    ).rejects.toThrow("Conversation mutation lock was lost before write");

    const work = await getConversationWorkState({
      conversationId: CONVERSATION_ID,
      state,
    });
    expect(work?.messages.map((message) => message.inboundMessageId)).toEqual([
      "m1",
    ]);
  });

  it("runs conversation work recovery from the core heartbeat", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    const records: EmittedLogRecord[] = [];
    const unregister = registerLogRecordSink((record) => records.push(record));
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    try {
      await runTestHeartbeat(queue, 62_000);
    } finally {
      unregister();
    }

    expect(queue.sentRecords()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `heartbeat:pending:${CONVERSATION_ID}:62000`,
      },
    ]);
    expect(
      records.find(
        (record) => record.eventName === "conversation.work.pending.requeued",
      )?.attributes,
    ).toMatchObject({
      "gen_ai.conversation.id": CONVERSATION_ID,
    });
  });

  it("injects messages that arrive during active execution at a safe boundary", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const injected: string[][] = [];

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          const first = await context.attempt.drain(async () => {});
          injected.push(first.map((message) => message.inboundMessageId));
          await appendInboundMessage(getAppContext(), {
            state: getAppContext().state,
            message: inboundMessage("m2", {
              createdAtMs: 2_000,
              receivedAtMs: 2_100,
            }),
            nowMs: 2_100,
          });
          const second = await context.attempt.drain(async () => {});
          injected.push(second.map((message) => message.inboundMessageId));
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    expect(injected).toEqual([["m1"], ["m2"]]);
  });

  it("clears the run marker after draining messages that arrived during active execution", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        queue,
        run: async (context) => {
          await context.attempt.drain(async () => {});
          await appendInboundMessage(getAppContext(), {
            state: getAppContext().state,
            message: inboundMessage("m2", {
              createdAtMs: 2_000,
              receivedAtMs: 2_100,
            }),
            nowMs: 2_100,
          });
          await context.attempt.drain(async () => {});
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "completed" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.needsRun).toBe(false);
    expect(state ? countPendingConversationMessages(state) : 0).toBe(0);
  });

  it("requeues instead of completing when final mailbox work remains", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        softYieldAfterMs: 1_000,
        run: async (context) => {
          await context.attempt.drain(async () => {});
          currentNowMs = 2_100;
          await appendInboundMessage(getAppContext(), {
            state: getAppContext().state,
            message: inboundMessage("m2", {
              createdAtMs: 2_000,
              receivedAtMs: 2_100,
            }),
            nowMs: currentNowMs,
          });
          return { status: "completed" };
        },
      }),
    ).resolves.toEqual({ status: "pending_requeued" });
    expect(queue.sentRecords()).toMatchObject([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `pending:${CONVERSATION_ID}:2100`,
      },
    ]);
  });

  it("yields cooperatively and leaves the conversation resumable", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        softYieldAfterMs: 240_000,
        run: async (context) => {
          await context.attempt.drain(async () => {});
          currentNowMs = 242_000;
          expect(context.shouldYield()).toBe(true);
          return { status: "yielded" };
        },
      }),
    ).resolves.toEqual({ status: "yielded" });

    const state = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(state?.lease).toBeUndefined();
    expect(state?.needsRun).toBe(true);
    expect(queue.sentRecords()).toMatchObject([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: `yield:${CONVERSATION_ID}:242000`,
      },
    ]);
  });

  it("does not count unattempted interrupt delivery when soft yield fails", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    let currentNowMs = 1_000;
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });

    await expect(
      processConversationWork(getAppContext(), conversationQueueMessage(), {
        state: getAppContext().state,
        nowMs: () => currentNowMs,
        queue,
        softYieldAfterMs: 1_000,
        run: async (context) => {
          await context.attempt.ack();
          await wakePausedTurn(
            getAppContext(),
            {
              conversationId: context.conversationId,
              destination: context.destination ?? SLACK_DESTINATION,
              expectedVersion: 2,
              turnId: "turn-1",
            },
            { queue, nowMs: currentNowMs },
          );
          await appendInboundMessage(getAppContext(), {
            state: getAppContext().state,
            message: inboundMessage("m2", {
              createdAtMs: 2_000,
              receivedAtMs: 2_000,
            }),
            nowMs: 2_000,
          });
          currentNowMs = 2_000;
          queue.rejectSends();
          return { status: "completed" };
        },
      }),
    ).rejects.toThrow("queue unavailable");

    const work = await getConversationWorkState({
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
    });
    expect(work).toMatchObject({
      messages: [
        expect.objectContaining({
          inboundMessageId: "m2",
        }),
      ],
    });
    expect(work?.messages[0]?.attemptCount).toBeUndefined();
  });

  it("keeps lease mutations token-bound", async () => {
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const lease = await startConversationWork(getAppContext(), {
      state: getAppContext().state,
      conversationId: CONVERSATION_ID,
      nowMs: 2_000,
    });
    expect(lease.status).toBe("acquired");
    if (lease.status !== "acquired") {
      return;
    }

    await expect(
      checkInConversationWork({
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        leaseToken: "wrong-token",
        nowMs: 3_000,
      }),
    ).resolves.toBe(false);
    await expect(
      drainConversationMailbox(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        leaseToken: "wrong-token",
        handle: async () => {},
        nowMs: 3_000,
      }),
    ).rejects.toThrow("lease is not held");
    await expect(
      completeConversationWork(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        leaseToken: "wrong-token",
        nowMs: 3_000,
      }),
    ).resolves.toBe("lost_lease");
    await expect(
      ackMessages(getAppContext(), {
        state: getAppContext().state,
        conversationId: CONVERSATION_ID,
        inboundMessageIds: ["m1"],
        leaseToken: "wrong-token",
        nowMs: 3_000,
      }),
    ).resolves.toBe(false);
  });

  it("deduplicates accepted fake queue payloads by idempotency key", async () => {
    const queue = createConversationWorkQueueTestAdapter();

    await expect(
      queue.send(conversationQueueMessage(), { idempotencyKey: "m1" }),
    ).resolves.toEqual({ messageId: "queue-1" });
    await expect(
      queue.send(conversationQueueMessage(), { idempotencyKey: "m1" }),
    ).resolves.toEqual({ messageId: "queue-1" });

    expect(queue.sendAttempts()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: "m1",
      },
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: "m1",
      },
    ]);
    expect(queue.sentRecords()).toEqual([
      {
        conversationId: CONVERSATION_ID,
        idempotencyKey: "m1",
      },
    ]);
    expect(queue.queuedMessages()).toEqual([conversationQueueMessage()]);
  });

  it("verifies signed Vercel Queue callback payloads", () => {
    useConfig({ secrets: { juniorSecret: "conversation-work-secret" } });
    const signedAtMs = 12_345;
    const maxSkewMs = 60 * 60 * 1000;
    const signed = signConversationQueueMessage(
      getAppContext(),
      conversationQueueMessage(),
      signedAtMs,
    );

    expect(
      verifySignedConversationQueueMessage(getAppContext(), signed, signedAtMs),
    ).toEqual(conversationQueueMessage());
    expect(
      verifySignedConversationQueueMessage(
        getAppContext(),
        {
          ...signed,
          conversationId: "slack:C123:forged",
        },
        signedAtMs,
      ),
    ).toBeUndefined();
    expect(
      verifySignedConversationQueueMessage(
        getAppContext(),
        {
          ...signed,
          signature: "deadbeef",
        },
        signedAtMs,
      ),
    ).toBeUndefined();
    expect(
      verifySignedConversationQueueMessage(
        getAppContext(),
        signed,
        signedAtMs + maxSkewMs + 1,
      ),
    ).toBeUndefined();
    expect(
      verifySignedConversationQueueMessage(
        getAppContext(),
        signed,
        signedAtMs - maxSkewMs - 1,
      ),
    ).toBeUndefined();
  });

  it("keeps queue signatures valid across default visibility redelivery", () => {
    useConfig({ secrets: { juniorSecret: "conversation-work-secret" } });
    const signedAtMs = 12_345;
    const signed = signConversationQueueMessage(
      getAppContext(),
      conversationQueueMessage(),
      signedAtMs,
    );

    expect(
      verifySignedConversationQueueMessage(
        getAppContext(),
        signed,
        signedAtMs + 330_000,
      ),
    ).toEqual(conversationQueueMessage());
  });

  it("processes Vercel Queue payloads through the leased worker", async () => {
    const queue = createConversationWorkQueueTestAdapter();
    await appendInboundMessage(getAppContext(), {
      state: getAppContext().state,
      message: inboundMessage("m1"),
      nowMs: 1_000,
    });
    const injected: string[] = [];

    await expect(
      processConversationQueueMessage(
        getAppContext(),
        conversationQueueMessage(),
        {
          queue,
          run: async (context) => {
            const messages = await context.attempt.drain(async () => {});
            injected.push(
              ...messages.map((message) => message.inboundMessageId),
            );
            return { status: "completed" };
          },
        },
      ),
    ).resolves.toEqual({ status: "completed" });

    expect(injected).toEqual(["m1"]);
  });

  it.each([
    { conversationId: CONVERSATION_ID },
    { schemaVersion: 1, conversationId: CONVERSATION_ID },
    { wrong: CONVERSATION_ID },
  ])("rejects non-v2 Vercel Queue payloads", async (message) => {
    const queue = createConversationWorkQueueTestAdapter();

    await expect(
      processConversationQueueMessage(getAppContext(), message, {
        queue,
        run: async () => ({ status: "completed" }),
      }),
    ).rejects.toThrow("Conversation queue message is malformed");
  });
});
