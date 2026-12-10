// The event search index. Each event write raises its Conversation's search
// watermark, and the event search heartbeat queues one index run for each
// Conversation with searchable events above it. No Turn end indexes, so
// every path that writes events gets indexed.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { eventIndexLockKey } from "@/conversations/event-embedding";
import { createSqlConversationEventStore } from "@/conversations/sql/history";
import { purgeConversationTree } from "@/conversations/sql/purge";
import { withLock } from "@/chat/state/locks";
import {
  CONVERSATION_WORK_LEASE_TTL_MS,
  CONVERSATION_WORK_MAX_RETRIES,
} from "@/chat/task-execution/store";
import {
  advanceSearchWatermark,
  SEARCHABLE_EVENT_TYPES,
} from "@/conversation-events/search-watermark";
import {
  juniorConversationEventEmbeddingSkips,
  juniorConversationEventEmbeddings,
  juniorConversationEventLexemes,
  juniorConversationEvents,
  juniorConversations,
} from "@/db/schema";
import { createPostgresJuniorSqlExecutor } from "@/db/postgres";
import type { AppContext } from "@/app/context";
import { setModelReplies } from "../fixtures/ai-emulator";
import { routeEmbeddings } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { slackSpawnInput } from "../fixtures/child-agents";
import {
  deferred,
  deliverPluginTask,
  queueEventSearchRuns,
  runEventSearchHeartbeat,
} from "../fixtures/conversation-work";
import { waitUntilApplicationWaitsOnLock } from "../fixtures/dashboard-reporting";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  createHarness,
  finishRun,
  startThread,
} from "../fixtures/thread-input";
import {
  createTurnHarness,
  hostTurnTools,
  ONE_STEP_LEASE_MS,
} from "../fixtures/turn-harness";

const CONVERSATION_ID = "slack:C123:1700000000.500000";

/** Searchable events of one Conversation, and those with stored rows. */
async function indexed(app: AppContext, conversationId: string) {
  const db = app.sql.db();
  const [events, lexemes, vectors] = await Promise.all([
    db
      .select({ seq: juniorConversationEvents.seq })
      .from(juniorConversationEvents)
      .where(
        and(
          eq(juniorConversationEvents.conversationId, conversationId),
          inArray(juniorConversationEvents.type, [...SEARCHABLE_EVENT_TYPES]),
        ),
      ),
    db
      .select({ seq: juniorConversationEventLexemes.seq })
      .from(juniorConversationEventLexemes)
      .where(eq(juniorConversationEventLexemes.conversationId, conversationId)),
    db
      .select({ seq: juniorConversationEventEmbeddings.seq })
      .from(juniorConversationEventEmbeddings)
      .where(
        eq(juniorConversationEventEmbeddings.conversationId, conversationId),
      ),
  ]);
  return {
    events: events.length,
    lexemes: lexemes.length,
    vectors: vectors.length,
  };
}

/** The search watermark of one Conversation. */
async function watermark(app: AppContext, conversationId: string) {
  const [row] = await app.sql
    .db()
    .select({
      indexed: juniorConversations.searchIndexedSeq,
      last: juniorConversations.lastSearchableSeq,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return row;
}

async function recordConversation(app: AppContext) {
  await app.stores.conversations.recordActivity({
    conversationId: CONVERSATION_ID,
    destination: { platform: "slack", teamId: "T123", channelId: "C123" },
    nowMs: Date.now(),
    source: "slack",
    visibility: "public",
  });
}

async function appendMessages(app: AppContext, count: number, from = 0) {
  await app.stores.events.append(
    CONVERSATION_ID,
    Array.from({ length: count }, (_, index) => ({
      createdAtMs: from + index + 1,
      data: {
        type: "message" as const,
        messageId: `m-deploy-${from + index}`,
        role: "assistant" as const,
        text: `Deploy step ${from + index} passed.`,
      },
    })),
  );
}

/** Seqs of one Conversation's events with a vector, and with a skip. */
async function embeddingRows(app: AppContext, conversationId: string) {
  const vectors = juniorConversationEventEmbeddings;
  const skips = juniorConversationEventEmbeddingSkips;
  const db = app.sql.db();
  const [vectorRows, skipRows] = await Promise.all([
    db
      .select({ seq: vectors.seq })
      .from(vectors)
      .where(eq(vectors.conversationId, conversationId))
      .orderBy(asc(vectors.seq)),
    db
      .select({ seq: skips.seq })
      .from(skips)
      .where(eq(skips.conversationId, conversationId))
      .orderBy(asc(skips.seq)),
  ]);
  return {
    rejected: skipRows.map((row) => row.seq),
    vectors: vectorRows.map((row) => row.seq),
  };
}

// The provider rejects every text with this word, as it rejects text that
// it cannot read.
const UNREADABLE = "unreadable";

function hasUnreadable(texts: string[]): boolean {
  return texts.some((text) => text.includes(UNREADABLE));
}

function gatewayError(status: number, type: string): Response {
  return Response.json(
    { error: { message: `Embedding failed (${type}).`, type } },
    // The AI SDK retries a 429 or 5xx at once, not after seconds.
    { headers: { "retry-after-ms": "0" }, status },
  );
}

async function appendUnreadableMessage(app: AppContext) {
  await app.stores.events.append(CONVERSATION_ID, [
    {
      createdAtMs: 3,
      data: {
        type: "message",
        messageId: "m-unreadable",
        role: "assistant",
        text: `Deploy log is ${UNREADABLE}.`,
      },
    },
  ]);
}

describe("event search index", () => {
  const testApp = useAppContext();

  it("indexes each Turn of a child agent from the heartbeat, also while it runs", async () => {
    const harness = await createHarness(testApp());
    try {
      const threadId = await startThread(testApp(), harness, "index-thread");
      // The heartbeat indexes what a running Turn wrote so far.
      let duringTurn: Awaited<ReturnType<typeof indexed>> | undefined;
      harness.onRun(async (run) => {
        await runEventSearchHeartbeat(testApp(), harness.queue);
        duringTurn = await indexed(testApp(), threadId);
        return await finishRun(testApp(), run);
      });
      await harness.drain(threadId);
      expect(duringTurn?.events).toBeGreaterThan(0);
      expect(duringTurn?.lexemes).toBe(duringTurn?.events);
      // The Turn's end wrote more events above the watermark.
      const ended = await watermark(testApp(), threadId);
      expect(ended!.last).toBeGreaterThan(ended!.indexed);
      await runEventSearchHeartbeat(testApp(), harness.queue);
      const thread = await indexed(testApp(), threadId);
      expect(thread.lexemes).toBe(thread.events);
      await expect(watermark(testApp(), threadId)).resolves.toEqual({
        indexed: ended!.last,
        last: ended!.last,
      });

      // A Task whose every try fails.
      const { childConversationId: taskId } = await spawnChildAgent(
        testApp(),
        {
          ...slackSpawnInput,
          idempotencyKey: `index-failed-task:${harness.agentName}`,
          kind: "task",
          parentToolCallId: "index-failed-task",
          parentTurnId: "index-failed-task",
        },
        {
          conversationStore: harness.conversationStore,
          queue: harness.queue,
          state: harness.state,
        },
      );
      harness.onRun(undefined);
      for (let tries = 0; tries < CONVERSATION_WORK_MAX_RETRIES; tries++) {
        await harness.drain(taskId);
        // The heartbeat recovers the try and indexes what it wrote.
        vi.setSystemTime(Date.now() + CONVERSATION_WORK_LEASE_TTL_MS + 1);
        await runEventSearchHeartbeat(testApp(), harness.queue);
      }
      const task = await indexed(testApp(), taskId);
      expect(task.events).toBeGreaterThan(0);
      expect(task.lexemes).toBe(task.events);
    } finally {
      await testApp().state.close();
      await harness.close();
    }
  });

  it("raises the watermark for a core Turn's step, before the Turn delivers", async () => {
    const harness = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
      leaseMs: ONE_STEP_LEASE_MS,
    });
    onTestFinished(() => harness.close());
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          { name: "systemTime", arguments: { timezone: "UTC" }, id: "call-1" },
        ],
      }),
    ]);
    await harness.send({ text: "What time is it?" });
    await harness.runWake();
    const db = harness.engineCtx.executor.db();
    const events = juniorConversationEvents;
    const [newest] = await db
      .select({ seq: events.seq, type: events.type })
      .from(events)
      .where(
        and(
          eq(events.conversationId, harness.conversationId),
          inArray(events.type, [...SEARCHABLE_EVENT_TYPES]),
        ),
      )
      .orderBy(desc(events.seq))
      .limit(1);
    expect(newest?.type).toBe("assistant_message");
    const [row] = await db
      .select({ last: juniorConversations.lastSearchableSeq })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, harness.conversationId));
    expect(row?.last).toBe(newest?.seq);
  });

  it("indexes events written outside a Turn, and only searchable events raise the watermark", async () => {
    await recordConversation(testApp());
    // A cost event has no searchable text, such as the cost of a run's
    // embeddings, so it starts no run.
    await testApp().stores.events.append(CONVERSATION_ID, [
      {
        createdAtMs: 1,
        data: {
          content: { costUsd: 0.0004, memories: [] },
          name: "memories_recalled",
          namespace: "memory",
          type: "structured_event",
          version: 1,
        },
      },
    ]);
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: -1,
      last: null,
    });
    await expect(queueEventSearchRuns(testApp())).resolves.toEqual([]);

    await appendMessages(testApp(), 2);
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: -1,
      last: 2,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toEqual({
      events: 2,
      lexemes: 2,
      vectors: 0,
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 2,
      last: 2,
    });
    await expect(queueEventSearchRuns(testApp())).resolves.toEqual([]);
  });

  it("moves the watermark only past indexed events, also past a write that commits during the move", async () => {
    await recordConversation(testApp());
    await appendMessages(testApp(), 2);
    await runEventSearchHeartbeat(testApp());
    // A run that read the watermark before this write, and indexed nothing
    // after it.
    await appendMessages(testApp(), 1, 2);
    await advanceSearchWatermark(testApp().sql, CONVERSATION_ID, undefined);
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 1,
      last: 2,
    });

    // The move waits for a write that holds the event lock, and then sees
    // its events.
    await runEventSearchHeartbeat(testApp());
    const executor = (applicationName: string) =>
      createPostgresJuniorSqlExecutor({
        applicationName,
        connectionString: process.env["DATABASE_URL"]!,
      });
    const writer = executor("junior-event-search-writer");
    const mover = executor("junior-event-search-mover");
    const observer = executor("junior-event-search-observer");
    const wrote = deferred();
    const commit = deferred();
    try {
      const write = writer.withLock("test:open-write", async () => {
        await createSqlConversationEventStore(writer, testApp().state).append(
          CONVERSATION_ID,
          [
            {
              createdAtMs: 4,
              data: {
                type: "message",
                messageId: "m-deploy-3",
                role: "assistant",
                text: "Deploy step 3 passed.",
              },
            },
          ],
        );
        wrote.resolve();
        await commit.promise;
      });
      await wrote.promise;
      const move = advanceSearchWatermark(mover, CONVERSATION_ID, undefined);
      await waitUntilApplicationWaitsOnLock(
        observer,
        "junior-event-search-mover",
        "pg_advisory_xact_lock",
      );
      commit.resolve();
      await Promise.all([write, move]);
    } finally {
      commit.resolve();
      await Promise.all([writer.close(), mover.close(), observer.close()]);
    }
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 2,
      last: 3,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 3,
      last: 3,
    });
  });

  it("leaves a run's Conversation to the next heartbeat while another run holds the index", async () => {
    await recordConversation(testApp());
    await appendMessages(testApp(), 1);
    const [run] = await queueEventSearchRuns(testApp());
    await withLock(
      testApp().state,
      eventIndexLockKey(CONVERSATION_ID),
      async () => {
        await deliverPluginTask(testApp(), run!);
      },
    );
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: -1,
      last: 0,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      lexemes: 1,
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 0,
      last: 0,
    });
  });

  it("moves the watermark past the events that a run stored before its limit", async () => {
    await recordConversation(testApp());
    // One more event than a run stores lexemes for.
    await appendMessages(testApp(), 2_001);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      lexemes: 2_000,
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 1_999,
      last: 2_000,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      lexemes: 2_001,
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 2_000,
      last: 2_000,
    });
  });

  it("indexes the events after a purge, which start again at seq 0", async () => {
    await recordConversation(testApp());
    await appendMessages(testApp(), 3);
    await runEventSearchHeartbeat(testApp());
    await purgeConversationTree(testApp(), {
      nowMs: Date.now(),
      rootConversationId: CONVERSATION_ID,
    });
    await appendMessages(testApp(), 2, 3);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toEqual({
      events: 2,
      lexemes: 2,
      vectors: 0,
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 1,
      last: 1,
    });
  });

  it("indexes a Conversation from before the watermark from its next write on", async () => {
    await recordConversation(testApp());
    await appendMessages(testApp(), 3);
    // The migration leaves older rows like this: no watermark, and no index.
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ lastSearchableSeq: null, searchIndexedSeq: -2 })
      .where(eq(juniorConversations.conversationId, CONVERSATION_ID));
    await expect(queueEventSearchRuns(testApp())).resolves.toEqual([]);

    await appendMessages(testApp(), 1, 3);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toEqual({
      events: 4,
      lexemes: 1,
      vectors: 0,
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 3,
      last: 3,
    });
  });
});

describe("event search index with event embeddings", () => {
  const testApp = useAppContext({
    options: { eventEmbeddings: { enabled: true } },
  });

  it("stores every vector of a long Conversation in one run, and embeds recent events again after a model change", async () => {
    await routeEmbeddings();
    await recordConversation(testApp());
    await appendMessages(testApp(), 600);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toEqual({
      events: 600,
      lexemes: 600,
      vectors: 600,
    });
    // The run's embedding cost events have no searchable text.
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 599,
      last: 599,
    });

    // The vectors of an older model.
    const vectors = juniorConversationEventEmbeddings;
    const [current] = await testApp()
      .sql.db()
      .select({ provider: vectors.provider, model: vectors.model })
      .from(vectors)
      .where(eq(vectors.conversationId, CONVERSATION_ID))
      .limit(1);
    await testApp()
      .sql.db()
      .update(vectors)
      .set({ model: "older-embedding-model" })
      .where(eq(vectors.conversationId, CONVERSATION_ID));
    // An event with lexemes, but only an older model's vector, stops the move.
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ searchIndexedSeq: 598 })
      .where(eq(juniorConversations.conversationId, CONVERSATION_ID));
    await advanceSearchWatermark(testApp().sql, CONVERSATION_ID, current);
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 598,
      last: 599,
    });
    await appendMessages(testApp(), 1, 600);
    await runEventSearchHeartbeat(testApp());
    const older = await testApp()
      .sql.db()
      .select({ seq: vectors.seq })
      .from(vectors)
      .where(
        and(
          eq(vectors.conversationId, CONVERSATION_ID),
          eq(vectors.model, "older-embedding-model"),
        ),
      );
    expect(older).toEqual([]);
    // The cost events of the first run's embeddings came before the message.
    const moved = await watermark(testApp(), CONVERSATION_ID);
    expect(moved!.last).toBeGreaterThan(599);
    expect(moved!.indexed).toBe(moved!.last);
  });

  it("embeds an event whose text is cut inside an emoji, and moves the watermark past it", async () => {
    await routeEmbeddings();
    await recordConversation(testApp());
    await appendMessages(testApp(), 1);
    // The embedding input limit falls between the halves of the emoji.
    await testApp().stores.events.append(CONVERSATION_ID, [
      {
        createdAtMs: 2,
        data: {
          type: "message",
          messageId: "m-emoji",
          role: "assistant",
          text: `${"a".repeat(7_999)}\u{1F600} deploy log ends here.`,
        },
      },
    ]);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toEqual({
      events: 2,
      lexemes: 2,
      vectors: 2,
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 1,
      last: 1,
    });
  });

  it("leaves out only an event that the provider rejects for its input, and never sends it again", async () => {
    const calls = await routeEmbeddings((texts) =>
      hasUnreadable(texts)
        ? gatewayError(400, "invalid_request_error")
        : undefined,
    );
    await recordConversation(testApp());
    await appendMessages(testApp(), 2);
    await appendUnreadableMessage(testApp());
    await appendMessages(testApp(), 1, 3);
    await runEventSearchHeartbeat(testApp());
    await expect(embeddingRows(testApp(), CONVERSATION_ID)).resolves.toEqual({
      rejected: [2],
      vectors: [0, 1, 3],
    });
    await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
      indexed: 3,
      last: 3,
    });

    const sent = calls.length;
    await appendMessages(testApp(), 1, 4);
    await runEventSearchHeartbeat(testApp());
    expect(calls.slice(sent).flat()).toEqual(["Deploy step 4 passed."]);
    const moved = await watermark(testApp(), CONVERSATION_ID);
    expect(moved!.indexed).toBe(moved!.last);
  });

  it.each([
    {
      failure: "rate limit",
      kind: "rate_limit",
      fails: hasUnreadable,
      response: () => gatewayError(429, "rate_limit_exceeded"),
    },
    {
      failure: "server error",
      kind: "server",
      fails: hasUnreadable,
      response: () => gatewayError(503, "internal_server_error"),
    },
    {
      failure: "auth failure",
      kind: "auth",
      fails: hasUnreadable,
      response: () => gatewayError(401, "authentication_error"),
    },
    // A model that the provider does not know rejects every text.
    {
      failure: "rejection of every text",
      kind: "invalid_request",
      fails: () => true,
      response: () => gatewayError(400, "invalid_request_error"),
    },
  ])(
    "leaves out no event after a $failure, and embeds it on a later heartbeat",
    async ({ fails, kind, response }) => {
      let failing = true;
      await routeEmbeddings((texts) =>
        failing && fails(texts) ? response() : undefined,
      );
      await recordConversation(testApp());
      await appendMessages(testApp(), 2);
      await appendUnreadableMessage(testApp());
      await expect(runEventSearchHeartbeat(testApp())).rejects.toThrow(
        `AI provider error: ${kind}`,
      );
      await expect(embeddingRows(testApp(), CONVERSATION_ID)).resolves.toEqual({
        rejected: [],
        vectors: [],
      });
      await expect(watermark(testApp(), CONVERSATION_ID)).resolves.toEqual({
        indexed: -1,
        last: 2,
      });

      failing = false;
      await runEventSearchHeartbeat(testApp());
      await expect(embeddingRows(testApp(), CONVERSATION_ID)).resolves.toEqual({
        rejected: [],
        vectors: [0, 1, 2],
      });
    },
  );
});
