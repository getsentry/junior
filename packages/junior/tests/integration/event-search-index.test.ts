// The event search index. Each event write marks its Conversation, and the
// event search heartbeat queues one index run for each mark. No Turn end
// indexes, so every path that writes events gets indexed.
import { describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { eventIndexLockKey } from "@/chat/conversations/event-embedding";
import { withLock } from "@/chat/state/locks";
import {
  CONVERSATION_WORK_LEASE_TTL_MS,
  CONVERSATION_WORK_MAX_RETRIES,
} from "@/chat/task-execution/store";
import {
  claimEventSearchPending,
  endEventSearchClaim,
  SEARCHABLE_EVENT_TYPES,
} from "@/conversation-events/search-pending";
import {
  juniorConversationEventEmbeddings,
  juniorConversationEventLexemes,
  juniorConversationEvents,
  juniorEventSearchPending,
} from "@/db/schema";
import type { AppContext } from "@/app/context";
import { routeEmbeddings } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { slackSpawnInput } from "../fixtures/child-agents";
import {
  deliverPluginTask,
  queueEventSearchRuns,
  runEventSearchHeartbeat,
} from "../fixtures/conversation-work";
import {
  createHarness,
  finishRun,
  startThread,
} from "../fixtures/thread-input";

const CONVERSATION_ID = "slack:C123:1700000000.500000";

/** Searchable events of one Conversation, and those with stored lexemes. */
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

/** The mark of one Conversation, with its row version. */
async function mark(app: AppContext, conversationId: string) {
  const [row] = await app.sql
    .db()
    .select({
      claimed: sql<boolean>`${juniorEventSearchPending.claimedAt} is not null`,
      version: sql<string>`ctid::text || ':' || xmin::text`,
    })
    .from(juniorEventSearchPending)
    .where(eq(juniorEventSearchPending.conversationId, conversationId));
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
      // The Turn's end wrote more events, so the Thread is marked again.
      await expect(mark(testApp(), threadId)).resolves.toMatchObject({
        claimed: false,
      });
      await runEventSearchHeartbeat(testApp(), harness.queue);
      const thread = await indexed(testApp(), threadId);
      expect(thread.lexemes).toBe(thread.events);
      await expect(mark(testApp(), threadId)).resolves.toBeUndefined();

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

  it("indexes events written outside a Turn, and only searchable events mark", async () => {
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
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toBeUndefined();

    await appendMessages(testApp(), 2);
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      claimed: false,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toEqual({
      events: 2,
      lexemes: 2,
      vectors: 0,
    });
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toBeUndefined();
  });

  it("marks with no new row version, and each run ends only its own claim", async () => {
    await recordConversation(testApp());
    await appendMessages(testApp(), 1);
    const first = await mark(testApp(), CONVERSATION_ID);
    await appendMessages(testApp(), 1, 1);
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toEqual(first);

    // The conflict locks the row until the write commits, so a claim does
    // not queue a run that cannot see the write's events.
    let written!: () => void;
    const wrote = new Promise<void>((resolve) => (written = resolve));
    let commit!: () => void;
    const committed = new Promise<void>((resolve) => (commit = resolve));
    const write = testApp().sql.withLock("test:open-write", async () => {
      await appendMessages(testApp(), 1, 2);
      written();
      await committed;
    });
    await wrote;
    try {
      await expect(
        claimEventSearchPending(testApp().sql.db(), 10),
      ).resolves.toEqual([]);
    } finally {
      commit();
      await write;
    }
    const [older] = await claimEventSearchPending(testApp().sql.db(), 10);
    expect(older?.conversationId).toBe(CONVERSATION_ID);

    // A write after the claim marks the Conversation again, and the next
    // heartbeat claims it for a newer run. The older run's end leaves the
    // newer claim, so the newer run can still ask for more.
    await appendMessages(testApp(), 1, 3);
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      claimed: false,
    });
    const [newer] = await claimEventSearchPending(testApp().sql.db(), 10);
    await endEventSearchClaim(testApp().sql.db(), older!, false);
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      claimed: true,
    });
    await endEventSearchClaim(testApp().sql.db(), newer!, true);
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      claimed: false,
    });
  });

  it("fails a run while another run holds the index, so the queue retries it", async () => {
    await recordConversation(testApp());
    await appendMessages(testApp(), 1);
    const [run] = await queueEventSearchRuns(testApp());
    await withLock(
      testApp().state,
      eventIndexLockKey(CONVERSATION_ID),
      async () => {
        await expect(deliverPluginTask(testApp(), run!)).rejects.toThrow(
          /busy/,
        );
      },
    );
    // The claim stays until a run ends it.
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      claimed: true,
    });
    await deliverPluginTask(testApp(), run!);
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      lexemes: 1,
    });
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toBeUndefined();
  });

  it("queues another run after a run stops at its limit", async () => {
    await recordConversation(testApp());
    // One more event than a run stores lexemes for.
    await appendMessages(testApp(), 2_001);
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      lexemes: 2_000,
    });
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      claimed: false,
    });
    await runEventSearchHeartbeat(testApp());
    await expect(indexed(testApp(), CONVERSATION_ID)).resolves.toMatchObject({
      lexemes: 2_001,
    });
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toBeUndefined();
  });
});

describe("event search index with event embeddings", () => {
  const testApp = useAppContext({
    options: { eventEmbeddings: { enabled: true } },
  });

  it("stores every vector of a long Conversation in one run", async () => {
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
    await expect(mark(testApp(), CONVERSATION_ID)).resolves.toBeUndefined();
  });
});
