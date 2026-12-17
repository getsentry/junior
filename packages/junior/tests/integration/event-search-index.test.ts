import { describe, expect, it, onTestFinished, vi } from "vitest";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { eventIndexLockKey } from "@/threads/event-embedding";
import { DEFAULT_MAX_LEXEME_EVENTS } from "@/threads/event-lexemes";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { purgeThreadTree } from "@/threads/sql/purge";
import { withLock } from "@/chat/state/locks";
import {
  THREAD_WORK_LEASE_TTL_MS,
  THREAD_WORK_MAX_RETRIES,
} from "@/chat/task-execution/store";
import {
  advanceSearchWatermark,
  SEARCHABLE_EVENT_TYPES,
} from "@/thread-events/search-watermark";
import {
  juniorThreadEventEmbeddingSkips,
  juniorThreadEventEmbeddings,
  juniorThreadEventLexemes,
  juniorThreadEvents,
  juniorThreads,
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
} from "../fixtures/thread-work";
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

const THREAD_ID = "slack:C123:1700000000.500000";

async function indexed(app: AppContext, threadId: string) {
  const db = app.sql.db();
  const [events, lexemes, vectors] = await Promise.all([
    db
      .select({ seq: juniorThreadEvents.seq })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          inArray(juniorThreadEvents.type, [...SEARCHABLE_EVENT_TYPES]),
        ),
      ),
    db
      .select({ seq: juniorThreadEventLexemes.seq })
      .from(juniorThreadEventLexemes)
      .where(eq(juniorThreadEventLexemes.threadId, threadId)),
    db
      .select({ seq: juniorThreadEventEmbeddings.seq })
      .from(juniorThreadEventEmbeddings)
      .where(eq(juniorThreadEventEmbeddings.threadId, threadId)),
  ]);
  return {
    events: events.length,
    lexemes: lexemes.length,
    vectors: vectors.length,
  };
}

async function watermark(app: AppContext, threadId: string) {
  const [row] = await app.sql
    .db()
    .select({
      indexed: juniorThreads.searchIndexedSeq,
      last: juniorThreads.lastSearchableSeq,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return row;
}

async function recordThread(app: AppContext) {
  await app.stores.threads.recordActivity({
    threadId: THREAD_ID,
    destination: { platform: "slack", teamId: "T123", channelId: "C123" },
    nowMs: Date.now(),
    source: "slack",
    visibility: "public",
  });
}

async function appendMessages(app: AppContext, count: number, from = 0) {
  await app.stores.events.append(
    THREAD_ID,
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

async function embeddingRows(app: AppContext, threadId: string) {
  const vectors = juniorThreadEventEmbeddings;
  const skips = juniorThreadEventEmbeddingSkips;
  const db = app.sql.db();
  const [vectorRows, skipRows] = await Promise.all([
    db
      .select({ seq: vectors.seq })
      .from(vectors)
      .where(eq(vectors.threadId, threadId))
      .orderBy(asc(vectors.seq)),
    db
      .select({ seq: skips.seq })
      .from(skips)
      .where(eq(skips.threadId, threadId))
      .orderBy(asc(skips.seq)),
  ]);
  return {
    rejected: skipRows.map((row) => row.seq),
    vectors: vectorRows.map((row) => row.seq),
  };
}

const UNREADABLE = "unreadable";

function hasUnreadable(texts: string[]): boolean {
  return texts.some((text) => text.includes(UNREADABLE));
}

function gatewayError(status: number, type: string): Response {
  return Response.json(
    { error: { message: `Embedding failed (${type}).`, type } },
    { headers: { "retry-after-ms": "0" }, status },
  );
}

async function appendUnreadableMessage(app: AppContext) {
  await app.stores.events.append(THREAD_ID, [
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
      let duringTurn: Awaited<ReturnType<typeof indexed>> | undefined;
      harness.onRun(async (run) => {
        await runEventSearchHeartbeat(testApp(), harness.queue);
        duringTurn = await indexed(testApp(), threadId);
        return await finishRun(testApp(), run);
      });
      await harness.drain(threadId);
      expect(duringTurn?.events).toBeGreaterThan(0);
      expect(duringTurn?.lexemes).toBe(duringTurn?.events);
      const ended = await watermark(testApp(), threadId);
      expect(ended!.last).toBeGreaterThan(ended!.indexed);
      await runEventSearchHeartbeat(testApp(), harness.queue);
      const thread = await indexed(testApp(), threadId);
      expect(thread.lexemes).toBe(thread.events);
      await expect(watermark(testApp(), threadId)).resolves.toEqual({
        indexed: ended!.last,
        last: ended!.last,
      });

      const { childThreadId: taskId } = await spawnChildAgent(
        testApp(),
        {
          ...slackSpawnInput,
          idempotencyKey: `index-failed-task:${harness.agentName}`,
          kind: "task",
          parentToolCallId: "index-failed-task",
          parentTurnId: "index-failed-task",
        },
        {
          threadStore: harness.threadStore,
          queue: harness.queue,
          state: harness.state,
        },
      );
      harness.onRun(undefined);
      for (let tries = 0; tries < THREAD_WORK_MAX_RETRIES; tries++) {
        await harness.drain(taskId);
        vi.setSystemTime(Date.now() + THREAD_WORK_LEASE_TTL_MS + 1);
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
    const events = juniorThreadEvents;
    const [newest] = await db
      .select({ seq: events.seq, type: events.type })
      .from(events)
      .where(
        and(
          eq(events.threadId, harness.threadId),
          inArray(events.type, [...SEARCHABLE_EVENT_TYPES]),
        ),
      )
      .orderBy(desc(events.seq))
      .limit(1);
    expect(newest?.type).toBe("assistant_message");
    const [row] = await db
      .select({ last: juniorThreads.lastSearchableSeq })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, harness.threadId));
    expect(row?.last).toBe(newest?.seq);
  });

  it("indexes events written outside a Turn, and only searchable events raise the watermark", async () => {
    await recordThread(testApp());
    await testApp().stores.events.append(THREAD_ID, [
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
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: -1,
      last: null,
    });
    await expect(queueEventSearchRuns(testApp())).resolves.toEqual([]);

    await appendMessages(testApp(), 2);
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: -1,
      last: 2,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), THREAD_ID)).resolves.toEqual({
      events: 2,
      lexemes: 2,
      vectors: 0,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 2,
      last: 2,
    });
    await expect(queueEventSearchRuns(testApp())).resolves.toEqual([]);
  });

  it("moves the watermark only past indexed events, also past a write that commits during the move", async () => {
    await recordThread(testApp());
    await appendMessages(testApp(), 2);
    await runEventSearchHeartbeat(testApp());
    await appendMessages(testApp(), 1, 2);
    await advanceSearchWatermark(testApp().sql, THREAD_ID, undefined);
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 1,
      last: 2,
    });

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
        await createSqlThreadEventStore(writer, testApp().state).append(
          THREAD_ID,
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
      const move = advanceSearchWatermark(mover, THREAD_ID, undefined);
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
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 2,
      last: 3,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 3,
      last: 3,
    });
  });

  it("leaves a run's Conversation to the next heartbeat while another run holds the index", async () => {
    await recordThread(testApp());
    await appendMessages(testApp(), 1);
    const [run] = await queueEventSearchRuns(testApp());
    await withLock(testApp().state, eventIndexLockKey(THREAD_ID), async () => {
      await deliverPluginTask(testApp(), run!);
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: -1,
      last: 0,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), THREAD_ID)).resolves.toMatchObject({
      lexemes: 1,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 0,
      last: 0,
    });
  });

  it("moves the watermark past the events that a run stored before its limit", async () => {
    await recordThread(testApp());
    await appendMessages(testApp(), DEFAULT_MAX_LEXEME_EVENTS + 1);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), THREAD_ID)).resolves.toMatchObject({
      lexemes: DEFAULT_MAX_LEXEME_EVENTS,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: DEFAULT_MAX_LEXEME_EVENTS - 1,
      last: DEFAULT_MAX_LEXEME_EVENTS,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), THREAD_ID)).resolves.toMatchObject({
      lexemes: DEFAULT_MAX_LEXEME_EVENTS + 1,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: DEFAULT_MAX_LEXEME_EVENTS,
      last: DEFAULT_MAX_LEXEME_EVENTS,
    });
  });

  it("indexes the events after a purge, which start again at seq 0", async () => {
    await recordThread(testApp());
    await appendMessages(testApp(), 3);
    await runEventSearchHeartbeat(testApp());
    await purgeThreadTree(testApp(), {
      nowMs: Date.now(),
      rootThreadId: THREAD_ID,
    });
    await appendMessages(testApp(), 2, 3);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), THREAD_ID)).resolves.toEqual({
      events: 2,
      lexemes: 2,
      vectors: 0,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 1,
      last: 1,
    });
  });

  it("indexes a Conversation from before the watermark from its next write on", async () => {
    await recordThread(testApp());
    await appendMessages(testApp(), 3);
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ lastSearchableSeq: null, searchIndexedSeq: -2 })
      .where(eq(juniorThreads.threadId, THREAD_ID));
    await expect(queueEventSearchRuns(testApp())).resolves.toEqual([]);

    await appendMessages(testApp(), 1, 3);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), THREAD_ID)).resolves.toEqual({
      events: 4,
      lexemes: 1,
      vectors: 0,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 3,
      last: 3,
    });
  });
});

describe("event search index with event embeddings", () => {
  const testApp = useAppContext({
    options: { eventEmbeddings: { enabled: true } },
  });

  it("stores every vector of a long Conversation over later runs, and embeds recent events again after a model change", async () => {
    await routeEmbeddings();
    await recordThread(testApp());
    await appendMessages(testApp(), 600);
    for (let run = 0; run < 600 / DEFAULT_MAX_LEXEME_EVENTS; run++) {
      await runEventSearchHeartbeat(testApp());
    }
    await expect(indexed(testApp(), THREAD_ID)).resolves.toEqual({
      events: 600,
      lexemes: 600,
      vectors: 600,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 599,
      last: 599,
    });

    const vectors = juniorThreadEventEmbeddings;
    const [current] = await testApp()
      .sql.db()
      .select({ provider: vectors.provider, model: vectors.model })
      .from(vectors)
      .where(eq(vectors.threadId, THREAD_ID))
      .limit(1);
    await testApp()
      .sql.db()
      .update(vectors)
      .set({ model: "older-embedding-model" })
      .where(eq(vectors.threadId, THREAD_ID));
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ searchIndexedSeq: 598 })
      .where(eq(juniorThreads.threadId, THREAD_ID));
    await advanceSearchWatermark(testApp().sql, THREAD_ID, current);
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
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
          eq(vectors.threadId, THREAD_ID),
          eq(vectors.model, "older-embedding-model"),
        ),
      );
    expect(older).toEqual([]);
    const moved = await watermark(testApp(), THREAD_ID);
    expect(moved!.last).toBeGreaterThan(599);
    expect(moved!.indexed).toBe(moved!.last);
  });

  it("embeds an event whose text is cut inside an emoji, and moves the watermark past it", async () => {
    await routeEmbeddings();
    await recordThread(testApp());
    await appendMessages(testApp(), 1);
    await testApp().stores.events.append(THREAD_ID, [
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
    await expect(indexed(testApp(), THREAD_ID)).resolves.toEqual({
      events: 2,
      lexemes: 2,
      vectors: 2,
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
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
    await recordThread(testApp());
    await appendMessages(testApp(), 2);
    await appendUnreadableMessage(testApp());
    await appendMessages(testApp(), 1, 3);
    await runEventSearchHeartbeat(testApp());
    await expect(embeddingRows(testApp(), THREAD_ID)).resolves.toEqual({
      rejected: [2],
      vectors: [0, 1, 3],
    });
    await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
      indexed: 3,
      last: 3,
    });

    const sent = calls.length;
    await appendMessages(testApp(), 1, 4);
    await runEventSearchHeartbeat(testApp());
    expect(calls.slice(sent).flat()).toEqual(["Deploy step 4 passed."]);
    const moved = await watermark(testApp(), THREAD_ID);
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
      await recordThread(testApp());
      await appendMessages(testApp(), 2);
      await appendUnreadableMessage(testApp());
      await expect(runEventSearchHeartbeat(testApp())).rejects.toThrow(
        `AI provider error: ${kind}`,
      );
      await expect(embeddingRows(testApp(), THREAD_ID)).resolves.toEqual({
        rejected: [],
        vectors: [],
      });
      await expect(watermark(testApp(), THREAD_ID)).resolves.toEqual({
        indexed: -1,
        last: 2,
      });

      failing = false;
      await runEventSearchHeartbeat(testApp());
      await expect(embeddingRows(testApp(), THREAD_ID)).resolves.toEqual({
        rejected: [],
        vectors: [0, 1, 2],
      });
    },
  );
});
