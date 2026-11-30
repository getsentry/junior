import { createWebSource } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSlackSource,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import type { ConversationStore } from "@/chat/conversations/store";
import type { PiMessage } from "@/chat/pi/messages";
import { historyItemFromPiMessage } from "@/core/history/items";
import { buildAgentsInstructionsMessage } from "@/chat/repository-instructions";
import { loadConfig } from "@/config";
import { installFreshAppContext } from "../../fixtures/app-context";
// Warm the module cache so the first test's timeout doesn't include the cold load.
import "@/chat/task-execution/checkpoint";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const satisfies Destination;
const SLACK_SOURCE = createSlackSource({
  teamId: "T123",
  channelId: "C123",
  threadTs: "1700000000.001",
  visibility: "private",
}) satisfies Source;
const SLACK_ACTOR = {
  platform: "slack",
  teamId: "T123",
  userId: "U123",
} as const;

function userMessage(text: string): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp: Date.now(),
  };
}

function assistantMessage(text: string, timestamp: number): PiMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "test-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    stopReason: "stop",
    timestamp,
  } as PiMessage;
}

function failingConversationStore(): ConversationStore {
  return {
    createChild: vi.fn(),
    get: vi.fn(),
    getConversationIdByProviderConversation: vi.fn(async () => undefined),
    bindProviderConversation: vi.fn(),
    claimProviderConversation: vi.fn(),
    getDestinationVisibility: vi.fn(async () => undefined),
    recordDestinationVisibility: vi.fn(),
    getRunMetrics: vi.fn(async () => undefined),
    findSlackDestinationByName: vi.fn(async () => undefined),
    recordActivity: vi.fn(async () => {
      throw new Error("conversation metadata unavailable");
    }),
    recordExecution: vi.fn(),
    failLostExecution: vi.fn(),
    listByActivity: vi.fn(),
  };
}

describe("turn checkpoint", () => {
  let app: AppContext;

  // Tests mock modules with `vi.doMock`, so each starts with fresh modules.
  beforeEach(async () => {
    vi.resetModules();
    app = await installFreshAppContext({
      config: loadConfig({
        env: process.env,
        options: { state: { adapter: "memory" } },
      }),
    });
  });

  afterEach(() => {
    vi.doUnmock("@/chat/logging");
    vi.doUnmock("@/chat/task-execution/turn-cursor");
  });

  it("keeps unfinished turn sessions for one day and terminal sessions for one hour", async () => {
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const stateAdapter = getStateAdapter();
    const set = vi.spyOn(stateAdapter, "set");
    const appendToList = vi.spyOn(stateAdapter, "appendToList");

    const runtimeContext = buildAgentsInstructionsMessage({
      text: "repo instructions",
    });
    await upsertTurnRecord(app, {
      conversationId: "local:ttl-split:turn",
      piMessages: [runtimeContext],
      source: SLACK_SOURCE,
      turnId: "turn-ttl-split",
      sliceId: 1,
      state: "running",
    });
    expect(set.mock.calls.at(-1)?.[1]).toMatchObject({
      source: SLACK_SOURCE,
    });
    expect(set.mock.calls.at(-1)?.[1]).not.toHaveProperty("runtimeContext");
    expect(set.mock.calls.at(-1)?.[1]).not.toHaveProperty("modelId");
    expect(set.mock.calls.at(-1)?.[2]).toBe(24 * 60 * 60 * 1000);
    expect(appendToList).toHaveBeenCalledTimes(1);
    expect(appendToList.mock.calls[0]?.[0]).toBe(
      "junior:turn_cursor:v2:conversation:local:ttl-split:turn:index",
    );
    // Recovery index stays on the resume window so terminal writes cannot
    // expire unfinished sibling summaries.
    expect(appendToList.mock.calls[0]?.[2]?.ttlMs).toBe(24 * 60 * 60 * 1000);
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");
    await expect(
      getTurnRecord(app, "local:ttl-split:turn", "turn-ttl-split"),
    ).resolves.toMatchObject({ source: SLACK_SOURCE });

    set.mockClear();
    appendToList.mockClear();
    await upsertTurnRecord(app, {
      source: createWebSource("local:ttl-split:turn"),
      conversationId: "local:ttl-split:turn",
      piMessages: [runtimeContext],
      turnId: "turn-ttl-split",
      sliceId: 1,
      state: "completed",
    });
    expect(set.mock.calls.at(-1)?.[1]).not.toHaveProperty("runtimeContext");
    expect(set.mock.calls.at(-1)?.[2]).toBe(60 * 60 * 1000);
    expect(appendToList).toHaveBeenCalledTimes(1);
    expect(appendToList.mock.calls[0]?.[2]?.ttlMs).toBe(24 * 60 * 60 * 1000);
  });

  it.each([
    {
      name: "the summary is terminal",
      cursorState: "running",
      summaryState: "completed",
    },
    {
      name: "the cursor is terminal",
      cursorState: "completed",
      summaryState: "running",
    },
  ] as const)(
    "does not let delayed progress replace completion when $name",
    async ({ cursorState, summaryState }) => {
      const {
        getTurnRecord,
        listTurnSummaries,
        recordTurnSummary,
        upsertTurnRecord,
      } = await import("@/chat/task-execution/turn-cursor");
      const conversationId = `agent-dispatch:delayed-${cursorState}`;
      const turnId = `dispatch:delayed-${cursorState}`;

      // Cursor and summary writes can finish in either order. A terminal state
      // in either store must prevent delayed progress from changing the result.
      await upsertTurnRecord(app, {
        source: createWebSource(conversationId),
        conversationId,
        turnId,
        sliceId: 1,
        state: cursorState,
        piMessages: [],
      });
      if (cursorState === "completed") {
        const { getStateAdapter } = await import("@/chat/state/adapter");
        const indexKey = `junior:turn_cursor:v2:conversation:${conversationId}:index`;
        const stateAdapter = getStateAdapter();
        await stateAdapter.delete(indexKey);
        await stateAdapter.appendToList(
          indexKey,
          {
            schemaVersion: 2,
            version: 1,
            conversationId,
            turnId,
            sliceId: 1,
            state: summaryState,
            updatedAtMs: Date.now(),
          },
          { ttlMs: 60_000 },
        );
      } else {
        await recordTurnSummary(app, {
          conversationId,
          turnId,
          sliceId: 1,
          state: summaryState,
        });
      }
      await recordTurnSummary(app, {
        conversationId,
        turnId,
        sliceId: 1,
        state: "running",
      });

      await expect(listTurnSummaries(app, conversationId)).resolves.toEqual([
        expect.objectContaining({ state: summaryState, turnId }),
      ]);
      await expect(getTurnRecord(app, conversationId, turnId)).resolves.toEqual(
        expect.objectContaining({ state: cursorState, turnId }),
      );
    },
  );

  it("keeps dispatch correlation write-once across session summaries", async () => {
    const { recordTurnSummary } =
      await import("@/chat/task-execution/turn-cursor");
    await recordTurnSummary(app, {
      conversationId: "agent-dispatch:dispatch_one",
      dispatchId: "dispatch_one",
      turnId: "dispatch:dispatch_one",
      sliceId: 1,
      state: "running",
    });

    await expect(
      recordTurnSummary(app, {
        conversationId: "agent-dispatch:dispatch_one",
        dispatchId: "dispatch_other",
        turnId: "dispatch:dispatch_one",
        sliceId: 1,
        state: "completed",
      }),
    ).rejects.toThrow("dispatchId cannot be changed");
  });

  it("reuses the latest stored transcript when the auth pause captured no messages", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    const priorMessages: PiMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "help me" }],
        timestamp: 1,
      },
    ];

    await upsertTurnRecord(app, {
      conversationId: "conversation-1",
      turnId: "turn-1",
      sliceId: 1,
      state: "paused",
      source: SLACK_SOURCE,
      piMessages: priorMessages,
      resumeReason: "auth",
      errorMessage: "initial auth pause",
    });

    const authSessionRecord = await saveTurnCheckpoint(app, {
      maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
      source: SLACK_SOURCE,
      mode: "paused",
      reason: "auth",
      conversationId: "conversation-1",
      turnId: "turn-1",
      sliceId: 1,
      messages: [],
      errorMessage: "plugin auth pause",
    });

    expect(authSessionRecord?.sliceId).toBe(2);

    const sessionRecord = await getTurnRecord(app, "conversation-1", "turn-1");
    expect(sessionRecord).toMatchObject({
      state: "paused",
      sliceId: 2,
      resumedFromSliceId: 1,
      resumeReason: "auth",
      source: SLACK_SOURCE,
      errorMessage: "plugin auth pause",
      piMessages: [priorMessages[0]],
    });
    // TODO(dcramer): Remove this legacy fixture after no deployed Turn cursor
    // can omit Actor.
    expect(sessionRecord).not.toHaveProperty("destination");
    expect(sessionRecord).not.toHaveProperty("actor");
  });

  it("keeps ops metadata in SQL and out of Redis turn-session records", async () => {
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { getConversationStore } = await import("@/chat/db");
    const stateAdapter = getStateAdapter();
    const set = vi.spyOn(stateAdapter, "set");
    const usage = { inputTokens: 7, outputTokens: 3 };

    await upsertTurnRecord(app, {
      actor: SLACK_ACTOR,
      channelName: "runtime-team",
      conversationId: "slack:C123:ops-bag",
      cumulativeDurationMs: 1_500,
      cumulativeUsage: usage,
      destination: SLACK_DESTINATION,
      piMessages: [userMessage("ship it")],
      turnId: "turn-ops-bag",
      sliceId: 1,
      source: SLACK_SOURCE,
      state: "running",
    });

    const redisRecord = set.mock.calls.at(-1)?.[1];
    for (const field of [
      "actors",
      "channelName",
      "cumulativeDurationMs",
      "cumulativeUsage",
      "loadedSkillNames",
      "modelId",
      "reasoningLevel",
    ]) {
      expect(redisRecord).not.toHaveProperty(field);
    }
    expect(redisRecord).toMatchObject({ actor: SLACK_ACTOR });
    await expect(
      getConversationStore().get({ conversationId: "slack:C123:ops-bag" }),
    ).resolves.toMatchObject({
      channelName: "runtime-team",
      executionMetrics: { durationMs: 1_500, usage },
    });
  });

  it("keeps the durable tool-call total on the Redis resume cursor", async () => {
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const stateAdapter = getStateAdapter();
    const set = vi.spyOn(stateAdapter, "set");

    await upsertTurnRecord(app, {
      source: createWebSource("local:tool-call-total"),
      conversationId: "local:tool-call-total",
      cumulativeToolCallCount: 42,
      piMessages: [userMessage("keep counting")],
      turnId: "turn-tool-call-total",
      sliceId: 1,
      state: "running",
    });

    const redisRecord = set.mock.calls.at(-1)?.[1];
    expect(redisRecord).toMatchObject({ cumulativeToolCallCount: 42 });
    expect(redisRecord).not.toHaveProperty("cumulativeDurationMs");

    await expect(
      getTurnRecord(app, "local:tool-call-total", "turn-tool-call-total"),
    ).resolves.toMatchObject({
      cumulativeToolCallCount: 42,
    });
  });

  it("keeps session metrics when a work-lease mirror advances the execution run", async () => {
    const { getConversationStore } = await import("@/chat/db");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const conversationStore = getConversationStore();
    const conversationId = "local:metrics-work-lease";
    const sessionId = "turn-metrics-work-lease";

    await upsertTurnRecord(app, {
      source: createWebSource(conversationId),
      conversationId,
      cumulativeDurationMs: 1_500,
      cumulativeUsage: { inputTokens: 7 },
      piMessages: [userMessage("metered turn")],
      turnId: sessionId,
      sliceId: 1,
      state: "running",
    });
    const conversation = await conversationStore.get({ conversationId });
    expect(conversation).toBeDefined();
    await conversationStore.recordExecution({
      conversationId,
      createdAtMs: conversation!.createdAtMs,
      execution: {
        runId: "work-lease-mirror",
        status: "running",
        updatedAtMs: conversation!.execution.updatedAtMs! + 1,
      },
      lastActivityAtMs: conversation!.lastActivityAtMs,
      metrics: null,
      updatedAtMs: conversation!.updatedAtMs + 1,
    });

    const recovered = await getTurnRecord(app, conversationId, sessionId);
    expect(recovered).toMatchObject({
      cumulativeDurationMs: 1_500,
      cumulativeUsage: { inputTokens: 7 },
    });
    await upsertTurnRecord(app, {
      source: createWebSource(conversationId),
      conversationId,
      piMessages: recovered!.piMessages,
      turnId: sessionId,
      sliceId: 2,
      state: "paused",
    });
    await expect(
      conversationStore.get({ conversationId }),
    ).resolves.toMatchObject({
      executionMetrics: {
        durationMs: 1_500,
        runId: sessionId,
        usage: { inputTokens: 7 },
      },
    });
  });

  it("does not inherit metrics from a prior session", async () => {
    const { getConversationStore } = await import("@/chat/db");
    const { recordTurnSummary, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const conversationStore = getConversationStore();
    const conversationId = "local:metrics-session-scope";

    await recordTurnSummary(app, {
      conversationId,
      cumulativeDurationMs: 1_500,
      cumulativeUsage: { inputTokens: 7 },
      turnId: "turn-first",
      sliceId: 1,
      state: "completed",
    });
    await upsertTurnRecord(app, {
      source: createWebSource(conversationId),
      conversationId,
      piMessages: [userMessage("second")],
      turnId: "turn-second",
      sliceId: 1,
      state: "running",
    });

    await expect(
      conversationStore.get({ conversationId }),
    ).resolves.toMatchObject({
      execution: { runId: "turn-second" },
      executionMetrics: { durationMs: 0 },
    });
  });

  it("keeps an older turn's metrics and the newer turn's status after a newer turn writes metrics", async () => {
    const { getConversationStore } = await import("@/chat/db");
    const { abandonTurnRecord, getTurnRecordForResume, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const conversationStore = getConversationStore();
    const conversationId = "local:metrics-older-turn";

    await upsertTurnRecord(app, {
      source: createWebSource(conversationId),
      conversationId,
      cumulativeDurationMs: 1_500,
      cumulativeUsage: { inputTokens: 7, cost: { total: 0.07 } },
      piMessages: [userMessage("needs auth")],
      resumeReason: "auth",
      turnId: "turn-paused",
      sliceId: 1,
      state: "paused",
    });
    const paused = await getTurnRecordForResume(
      app,
      conversationId,
      "turn-paused",
    );
    await upsertTurnRecord(app, {
      source: createWebSource(conversationId),
      conversationId,
      cumulativeDurationMs: 500,
      cumulativeUsage: { inputTokens: 3, cost: { total: 0.03 } },
      piMessages: [...paused!.piMessages, userMessage("newer message")],
      turnId: "turn-newer",
      sliceId: 1,
      state: "running",
    });

    // A resume of the older Turn continues from its own totals.
    await expect(
      getTurnRecordForResume(app, conversationId, "turn-paused"),
    ).resolves.toMatchObject({
      cumulativeDurationMs: 1_500,
      cumulativeUsage: { inputTokens: 7, cost: { total: 0.07 } },
    });

    await abandonTurnRecord(app, { conversationId, turnId: "turn-paused" });

    await expect(
      conversationStore.get({ conversationId }),
    ).resolves.toMatchObject({
      execution: { runId: "turn-newer", status: "running" },
      executionMetrics: { durationMs: 500, runId: "turn-newer" },
    });
    await expect(
      conversationStore.getRunMetrics({
        conversationId,
        runId: "turn-paused",
      }),
    ).resolves.toEqual({
      durationMs: 1_500,
      usage: { inputTokens: 7, cost: { total: 0.07 } },
    });
  });

  it("records Slack turn activity without replacing confirmed visibility", async () => {
    vi.useFakeTimers({ now: 10_000 });
    const { upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { getConversationStore } = await import("@/chat/db");
    const { resolveDestinationVisibility } =
      await import("@/chat/conversations/destination-visibility");
    const { appendInboundMessage } =
      await import("@/chat/task-execution/store");
    const conversationStore = getConversationStore();

    try {
      await conversationStore.recordActivity({
        conversationId: "slack:C123:turn-activity",
        destination: SLACK_DESTINATION,
        nowMs: 8_000,
        source: "slack",
        visibility: "public",
      });
      await appendInboundMessage({
        state: app.state,
        message: {
          input: {
            authorId: "U123",
            text: "start",
          },
          conversationId: "slack:C123:turn-activity",
          createdAtMs: 9_000,
          destination: SLACK_DESTINATION,
          inboundMessageId: "turn-activity-message",
          receivedAtMs: 9_000,
          delivery: "defer",
          source: "slack",
        },
        nowMs: 9_000,
      });
      await upsertTurnRecord(app, {
        channelName: "runtime-team",
        conversationId: "slack:C123:turn-activity",
        destination: SLACK_DESTINATION,
        piMessages: [userMessage("ship it")],
        turnId: "turn-activity",
        sliceId: 1,
        source: SLACK_SOURCE,
        state: "completed",
        surface: "slack",
      });

      await expect(
        conversationStore.get({
          conversationId: "slack:C123:turn-activity",
        }),
      ).resolves.toMatchObject({
        channelName: "runtime-team",
        conversationId: "slack:C123:turn-activity",
        destination: SLACK_DESTINATION,
        lastActivityAtMs: 10_000,
        sessionSource: SLACK_SOURCE,
        source: "slack",
        visibility: "public",
      });
      await expect(
        resolveDestinationVisibility({ destination: SLACK_DESTINATION }),
      ).resolves.toBe("public");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stores Source and Actor on the Turn while keeping Destination out of Redis", async () => {
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { getTurnRecord, listTurnSummaries, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { turnCursorKey } =
      await import("@/chat/task-execution/turn-cursor-keys");
    const conversationId = "slack:C123:no-nested-routing";
    const turnId = "turn-no-nested-routing";
    const conversationStore: ConversationStore = {
      createChild: vi.fn(),
      get: vi.fn(),
      getConversationIdByProviderConversation: vi.fn(async () => undefined),
      bindProviderConversation: vi.fn(),
      claimProviderConversation: vi.fn(),
      getDestinationVisibility: vi.fn(async () => undefined),
      recordDestinationVisibility: vi.fn(),
      getRunMetrics: vi.fn(async () => undefined),
      findSlackDestinationByName: vi.fn(async () => undefined),
      recordActivity: vi.fn(async () => undefined),
      recordExecution: vi.fn(async () => undefined),
      failLostExecution: vi.fn(),
      listByActivity: vi.fn(),
    };

    await upsertTurnRecord(app, {
      actor: SLACK_ACTOR,
      conversationId,
      conversationStore,
      destination: SLACK_DESTINATION,
      piMessages: [userMessage("keep routing in sql")],
      turnId: turnId,
      sliceId: 1,
      source: SLACK_SOURCE,
      state: "running",
      surface: "slack",
    });

    const stateAdapter = getStateAdapter();
    await stateAdapter.connect();
    const stored = await stateAdapter.get(
      turnCursorKey(conversationId, turnId),
    );
    expect(stored).toEqual(
      expect.objectContaining({
        conversationId,
        turnId,
        state: "running",
      }),
    );
    expect(stored).not.toHaveProperty("destination");
    expect(stored).toMatchObject({
      actor: SLACK_ACTOR,
      publishExternally: true,
      source: SLACK_SOURCE,
    });

    const summaries = await listTurnSummaries(app, conversationId);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).not.toHaveProperty("destination");
    expect(summaries[0]).not.toHaveProperty("source");
    expect(summaries[0]).not.toHaveProperty("actor");

    // Materialized reads restore Source and Actor without restoring Destination.
    const record = await getTurnRecord(app, conversationId, turnId);
    expect(record).toMatchObject({
      conversationId,
      turnId: turnId,
      state: "running",
    });
    expect(record).not.toHaveProperty("destination");
    expect(record).toMatchObject({
      actor: SLACK_ACTOR,
      source: SLACK_SOURCE,
    });

    expect(conversationStore.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId,
        destination: SLACK_DESTINATION,
        sessionSource: SLACK_SOURCE,
        source: "slack",
      }),
    );
    expect(conversationStore.recordExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId,
        destination: SLACK_DESTINATION,
        source: "slack",
      }),
    );
  });

  it("requires v2, keeps the Actor Identity id, and ignores unknown fields in stored turn cursors", async () => {
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { turnCursorKey } =
      await import("@/chat/task-execution/turn-cursor-keys");
    const { getSqlExecutor } = await import("@/chat/db");
    const { resolveActorIdentityId } = await import("@/chat/identities/actor");
    const conversationId = "slack:C123:cursor-unknown-fields";
    const turnId = "turn-unknown-fields";
    // The Identity id a newer worker saved. It is not this Actor's own id.
    const savedIdentityId = await resolveActorIdentityId(getSqlExecutor(), {
      ...SLACK_ACTOR,
      userId: "U-saved",
    });
    const stateAdapter = getStateAdapter();
    await stateAdapter.connect();
    await stateAdapter.set(
      turnCursorKey(conversationId, turnId),
      {
        schemaVersion: 2,
        version: 1,
        conversationId,
        turnId,
        sliceId: 1,
        state: "paused",
        startedAtMs: 1_000,
        lastProgressAtMs: 1_000,
        updatedAtMs: 1_000,
        committedSeq: -1,
        cumulativeDurationMs: 0,
        destination: SLACK_DESTINATION,
        source: SLACK_SOURCE,
        actor: {
          platform: "slack",
          teamId: "T123",
          userId: "U123",
        },
        actorIdentityId: savedIdentityId,
        deprecatedFlag: true,
        resumeReason: "timeout",
      },
      60_000,
    );

    const stored = await stateAdapter.get(
      turnCursorKey(conversationId, turnId),
    );
    await stateAdapter.set(
      turnCursorKey(conversationId, turnId),
      { ...(stored as Record<string, unknown>), schemaVersion: undefined },
      60_000,
    );
    await expect(getTurnRecord(app, conversationId, turnId)).rejects.toThrow(
      "Invalid input: expected 2",
    );
    await stateAdapter.set(
      turnCursorKey(conversationId, turnId),
      stored,
      60_000,
    );

    const record = await getTurnRecord(app, conversationId, turnId);
    expect(record).toMatchObject({ schemaVersion: 2, state: "paused" });
    expect(record).not.toHaveProperty("destination");
    expect(record).toMatchObject({
      actor: SLACK_ACTOR,
      actorIdentityId: savedIdentityId,
      source: SLACK_SOURCE,
    });
    expect(record).not.toHaveProperty("deprecatedFlag");

    // A resume slice rewrites the cursor and keeps the id that a newer worker
    // saved, even though this caller does not pass it.
    await upsertTurnRecord(app, {
      conversationId,
      destination: SLACK_DESTINATION,
      piMessages: [userMessage("resume")],
      turnId,
      sliceId: 2,
      source: SLACK_SOURCE,
      state: "running",
    });
    await expect(
      stateAdapter.get(turnCursorKey(conversationId, turnId)),
    ).resolves.toMatchObject({
      actorIdentityId: savedIdentityId,
      sliceId: 2,
    });
  });

  it("fails before storing a turn-session record when SQL metadata fails", async () => {
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    await expect(
      upsertTurnRecord(app, {
        source: createWebSource("slack:C123:metadata-failure"),
        conversationId: "slack:C123:metadata-failure",
        conversationStore: failingConversationStore(),
        destination: SLACK_DESTINATION,
        piMessages: [userMessage("persist anyway")],
        turnId: "turn-metadata-failure",
        sliceId: 1,
        state: "completed",
        surface: "slack",
      }),
    ).rejects.toThrow("conversation metadata unavailable");

    await expect(
      getTurnRecord(
        app,
        "slack:C123:metadata-failure",
        "turn-metadata-failure",
      ),
    ).resolves.toBeUndefined();
  });

  it("fails before storing a turn-session summary when SQL metadata fails", async () => {
    const { listTurnSummaries, recordTurnSummary } =
      await import("@/chat/task-execution/turn-cursor");

    await expect(
      recordTurnSummary(app, {
        conversationId: "slack:C123:summary-metadata-failure",
        conversationStore: failingConversationStore(),
        destination: SLACK_DESTINATION,
        turnId: "turn-summary-metadata-failure",
        sliceId: 1,
        state: "failed",
        surface: "slack",
      }),
    ).rejects.toThrow("conversation metadata unavailable");

    await expect(
      listTurnSummaries(app, "slack:C123:summary-metadata-failure"),
    ).resolves.toEqual([]);
  });

  it("reads the conversation recovery index only", async () => {
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { listTurnSummaries } =
      await import("@/chat/task-execution/turn-cursor");
    const getList = vi.spyOn(getStateAdapter(), "getList");

    await expect(
      listTurnSummaries(app, "slack:C123:bounded-summary"),
    ).resolves.toEqual([]);
    expect(getList).toHaveBeenCalledExactlyOnceWith(
      "junior:turn_cursor:v2:conversation:slack:C123:bounded-summary:index",
    );
  });

  it("ignores unknown and invalid recovery-index entries", async () => {
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { listTurnSummaries } =
      await import("@/chat/task-execution/turn-cursor");
    const stateAdapter = getStateAdapter();
    await stateAdapter.connect();
    const conversationId = "slack:C123:summary-unknown-fields";
    const indexKey = `junior:turn_cursor:v2:conversation:${conversationId}:index`;
    const requester = {
      platform: "slack",
      teamId: "T123",
      userId: "U123",
      userName: "alice",
    };

    await stateAdapter.appendToList(
      indexKey,
      { invalid: true },
      { ttlMs: 60_000 },
    );
    await stateAdapter.appendToList(
      indexKey,
      {
        schemaVersion: 2,
        version: 1,
        conversationId,
        cumulativeDurationMs: 0,
        lastProgressAtMs: 2,
        requester,
        turnId: "turn-summary-unknown-fields",
        sliceId: 1,
        startedAtMs: 1,
        state: "paused",
        updatedAtMs: 3,
      },
      { ttlMs: 60_000 },
    );

    const summaries = await listTurnSummaries(app, conversationId);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      conversationId,
      turnId: "turn-summary-unknown-fields",
      state: "paused",
    });
    expect(summaries[0]).not.toHaveProperty("requester");
  });

  it("materializes auth completion events appended after the pause record", async () => {
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { recordAuthorizationCompleted } =
      await import("@/chat/conversations/projection");

    const userMessage: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "list my orgs" }],
      timestamp: 1,
    } as PiMessage;

    await upsertTurnRecord(app, {
      source: createWebSource("conversation-auth-complete"),
      conversationId: "conversation-auth-complete",
      turnId: "turn-auth-complete",
      sliceId: 1,
      state: "paused",
      piMessages: [userMessage],
      resumeReason: "auth",
      errorMessage: "plugin auth pause",
    });
    await recordAuthorizationCompleted({
      conversationId: "conversation-auth-complete",
      kind: "plugin",
      provider: "sentry",
      actorId: "U123",
      authorizationId: "auth-1",
    });

    await expect(
      getTurnRecord(app, "conversation-auth-complete", "turn-auth-complete"),
    ).resolves.toMatchObject({
      state: "paused",
      piMessages: [
        userMessage,
        {
          role: "user",
          content: [
            {
              type: "text",
              text: 'Authorization completed for provider "sentry". Continue the newest request that waited for it and retry the provider operation. If a later message from the person dropped that request, do not continue it; say only that sentry is connected.',
            },
          ],
        },
      ],
    });
  });

  it("dual-writes actor identity to SQL without storing it in redis", async () => {
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { turnCursorKey } =
      await import("@/chat/task-execution/turn-cursor-keys");
    const { getConversationStore } = await import("@/chat/db");

    const conversationId = "slack:C123:actor-empty-commit";
    const sessionId = "turn-actor-empty-commit";
    const userMessage: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "keep going" }],
      timestamp: 1,
    } as PiMessage;
    const actor = {
      platform: "slack" as const,
      teamId: "T123",
      userId: "U123",
      userName: "alice",
      fullName: "Alice Example",
      email: "alice@sentry.io",
    };

    await upsertTurnRecord(app, {
      conversationId,
      turnId: sessionId,
      sliceId: 1,
      state: "paused",
      destination: SLACK_DESTINATION,
      source: SLACK_SOURCE,
      piMessages: [userMessage],
      actor,
      resumeReason: "timeout",
      surface: "slack",
    });

    const record = await getTurnRecord(app, conversationId, sessionId);
    expect(record).toMatchObject({
      actor,
      piMessages: [userMessage],
      state: "paused",
    });

    const stateAdapter = getStateAdapter();
    await stateAdapter.connect();
    const stored = await stateAdapter.get(
      turnCursorKey(conversationId, sessionId),
    );
    expect(stored).toMatchObject({ actor });

    await expect(
      getConversationStore().get({ conversationId }),
    ).resolves.toMatchObject({
      actor: {
        platform: "slack",
        teamId: "T123",
        slackUserId: "U123",
        slackUserName: "alice",
        fullName: "Alice Example",
        email: "alice@sentry.io",
      },
    });
  });

  it("persists turn transcript scope and actor in the event log", async () => {
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { commitMessages, loadConversationProjection } =
      await import("@/chat/conversations/projection");
    const { loadTurnStart } =
      await import("@/chat/conversations/turn-lifecycle");
    const { savedTurnMessages } =
      await import("@/chat/task-execution/turn-membership");
    const { recordTurnStart } = await import("../../fixtures/turn-start");

    const previousQuestion: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "previous question" }],
      timestamp: 1,
    } as PiMessage;
    const currentQuestion: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "current question" }],
      timestamp: 2,
    } as PiMessage;

    await commitMessages({
      conversationId: "conversation-turn-scope",
      messages: [previousQuestion],
    });
    await recordTurnStart("conversation-turn-scope", "turn-scope");
    await upsertTurnRecord(app, {
      source: createWebSource("conversation-turn-scope"),
      conversationId: "conversation-turn-scope",
      turnId: "turn-scope",
      sliceId: 1,
      state: "running",
      piMessages: [previousQuestion, currentQuestion],
      actor: {
        platform: "slack",
        teamId: "T123",
        userId: "U123",
        userName: "alice",
      },
    });
    await upsertTurnRecord(app, {
      source: createWebSource("conversation-turn-scope"),
      conversationId: "conversation-turn-scope",
      turnId: "turn-scope",
      sliceId: 2,
      state: "completed",
      piMessages: [previousQuestion, currentQuestion],
    });

    const scoped = await getTurnRecord(
      app,
      "conversation-turn-scope",
      "turn-scope",
    );
    expect(scoped).toMatchObject({
      piMessages: [previousQuestion, currentQuestion],
    });
    expect(
      savedTurnMessages(
        scoped!,
        await loadTurnStart(app, "conversation-turn-scope", "turn-scope"),
      ).map(({ message }) => message),
    ).toEqual([currentQuestion]);
    expect(scoped).toMatchObject({ actor: SLACK_ACTOR });
    const projection = await loadConversationProjection({
      conversationId: "conversation-turn-scope",
    });
    expect(projection.messages).toEqual([previousQuestion, currentQuestion]);
    const instructionActor = projection.provenance
      .filter((entry) => entry.authority === "instruction" && entry.actor)
      .at(-1)?.actor;
    expect(instructionActor).toMatchObject({
      platform: "slack",
      teamId: "T123",
      userId: "U123",
      userName: "alice",
    });
  });

  it("persists and materializes per-message provenance aligned to piMessages", async () => {
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    const priorContext: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "prior context" }],
      timestamp: 1,
    } as PiMessage;
    const currentQuestion: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "current question" }],
      timestamp: 2,
    } as PiMessage;
    const answer = assistantMessage("answer", 3);

    await upsertTurnRecord(app, {
      source: createWebSource("conversation-provenance"),
      conversationId: "conversation-provenance",
      turnId: "turn-provenance",
      sliceId: 1,
      state: "completed",
      piMessages: [priorContext, currentQuestion, answer],
      actor: {
        platform: "slack",
        teamId: "T123",
        userId: "U123",
        userName: "alice",
      },
    });

    const record = await getTurnRecord(
      app,
      "conversation-provenance",
      "turn-provenance",
    );
    // The current turn's user input is an instruction attributed to its actor;
    // prior context and assistant output are unattributed context.
    expect(record?.piMessageProvenance).toEqual([
      { authority: "context" },
      {
        authority: "instruction",
        actor: {
          platform: "slack",
          teamId: "T123",
          userId: "U123",
          userName: "alice",
        },
      },
      { authority: "context" },
    ]);
    expect(record?.piMessageProvenance).toHaveLength(record!.piMessages.length);
  });

  it("derives run actors from steered message provenance while preserving the run actor", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");

    const alice = {
      platform: "slack" as const,
      teamId: "T123",
      userId: "U_ALICE",
      userName: "alice",
    };
    const bob = {
      platform: "slack" as const,
      teamId: "T123",
      userId: "U_BOB",
      userName: "bob",
    };
    const aliceMessage: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "start the deploy" }],
      timestamp: 1,
    } as PiMessage;
    const bobMessage: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "actually wait, run the tests first" }],
      timestamp: 2,
    } as PiMessage;

    await saveTurnCheckpoint(app, {
      source: createWebSource("conversation-multi-actor"),
      mode: "running",
      conversationId: "conversation-multi-actor",
      turnId: "turn-multi-actor",
      sliceId: 1,
      messages: [aliceMessage],
      actor: alice,
    });
    // A second human steers the same run; their message commits as an
    // instruction attributed to bob, while Alice remains the bound run actor.
    await saveTurnCheckpoint(app, {
      source: createWebSource("conversation-multi-actor"),
      mode: "running",
      conversationId: "conversation-multi-actor",
      turnId: "turn-multi-actor",
      sliceId: 2,
      messages: [aliceMessage, bobMessage],
      actor: alice,
      trailingMessageProvenance: [{ authority: "instruction", actor: bob }],
    });
    // JUNIOR-PM: a redelivered worker saves input that is already committed.
    // It must keep the committed provenance instead of failing every retry.
    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-multi-actor"),
        mode: "running",
        conversationId: "conversation-multi-actor",
        turnId: "turn-multi-actor",
        sliceId: 2,
        messages: [aliceMessage, bobMessage],
        actor: alice,
        trailingMessageProvenance: [{ authority: "instruction", actor: alice }],
      }),
    ).resolves.toBeDefined();

    // getTurnRecord re-materializes from the stored record and the
    // committed provenance, so this is also the continuation/materialization
    // path — it must reproduce the same first-seen-ordered set.
    const record = await getTurnRecord(
      app,
      "conversation-multi-actor",
      "turn-multi-actor",
    );
    expect(record).toMatchObject({ actor: alice });
    expect(record?.piMessageProvenance).toEqual([
      { authority: "instruction", actor: alice },
      { authority: "instruction", actor: bob },
    ]);
    expect(record?.actors).toEqual([alice, bob]);
  });

  it("has an empty run-actors set for a system-actor run with no human instructions", async () => {
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    await upsertTurnRecord(app, {
      source: createWebSource("conversation-system-actor"),
      conversationId: "conversation-system-actor",
      turnId: "turn-system-actor",
      sliceId: 1,
      state: "completed",
      // No actor: nothing is attributed as an instruction actor.
      piMessages: [userMessage("system dispatch input")],
    });

    const record = await getTurnRecord(
      app,
      "conversation-system-actor",
      "turn-system-actor",
    );
    expect(record?.actors).toEqual([]);
  });

  it("carries cumulative diagnostics across pause records", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    await upsertTurnRecord(app, {
      source: createWebSource("conversation-1"),
      conversationId: "conversation-1",
      turnId: "turn-1",
      sliceId: 1,
      state: "paused",
      piMessages: [
        {
          role: "user",
          content: [{ type: "text", text: "continue me" }],
          timestamp: 1,
        },
      ],
      resumeReason: "timeout",
      cumulativeDurationMs: 1_500,
      cumulativeUsage: {
        inputTokens: 10,
        outputTokens: 3,
        reasoningTokens: 1,
        cost: { input: 0.001, output: 0.002, total: 0.003 },
      },
    });

    await saveTurnCheckpoint(app, {
      maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
      source: SLACK_SOURCE,
      mode: "paused",
      reason: "timeout",
      conversationId: "conversation-1",
      turnId: "turn-1",
      sliceId: 1,
      durationMs: 2_250,
      usage: {
        outputTokens: 7,
        cachedInputTokens: 2,
        reasoningTokens: 4,
        cost: {
          input: 0.004,
          output: 0.005,
          cacheRead: 0.0001,
          total: 0.0091,
        },
      },
      messages: [],
      errorMessage: "timed out again",
    });

    const sessionRecord = await getTurnRecord(app, "conversation-1", "turn-1");
    expect(sessionRecord).toMatchObject({
      cumulativeDurationMs: 3_750,
      cumulativeUsage: {
        inputTokens: 10,
        outputTokens: 10,
        cachedInputTokens: 2,
        reasoningTokens: 5,
        cost: {
          input: 0.005,
          output: 0.007,
          cacheRead: 0.0001,
          total: 0.0121,
        },
      },
    });
  });

  it("fails timeout sessions instead of scheduling beyond the execution limit", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    const piMessages: PiMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "keep trying" }],
        timestamp: 1,
      },
    ];

    await upsertTurnRecord(app, {
      source: createWebSource("conversation-timeout-cap"),
      conversationId: "conversation-timeout-cap",
      turnId: "turn-timeout-cap",
      sliceId: app.config.bot.maxSlicesPerTurn,
      state: "paused",
      piMessages,
      resumeReason: "timeout",
      cumulativeDurationMs: 12_000,
    });

    await expect(
      saveTurnCheckpoint(app, {
        maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
        source: createWebSource("conversation-timeout-cap"),
        mode: "paused",
        reason: "timeout",
        conversationId: "conversation-timeout-cap",
        turnId: "turn-timeout-cap",
        sliceId: app.config.bot.maxSlicesPerTurn,
        durationMs: 3_000,
        messages: piMessages,
        errorMessage: "timed out again",
      }),
    ).rejects.toThrow(/execution limit/);

    await expect(
      getTurnRecord(app, "conversation-timeout-cap", "turn-timeout-cap"),
    ).resolves.toMatchObject({
      state: "failed",
      sliceId: app.config.bot.maxSlicesPerTurn,
      cumulativeDurationMs: 15_000,
      errorMessage: expect.stringContaining("execution limit"),
      piMessages,
    });
  });

  it("falls back to the last stored safe boundary when auth pause captures a non-continuable tail", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    const safeBoundary: PiMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "connect and answer" }],
        timestamp: 1,
      },
    ];

    await upsertTurnRecord(app, {
      source: createWebSource("conversation-auth-tail"),
      conversationId: "conversation-auth-tail",
      turnId: "turn-auth-tail",
      sliceId: 1,
      state: "running",
      piMessages: safeBoundary,
    });

    const authSessionRecord = await saveTurnCheckpoint(app, {
      maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
      source: createWebSource("conversation-auth-tail"),
      mode: "paused",
      reason: "auth",
      conversationId: "conversation-auth-tail",
      turnId: "turn-auth-tail",
      sliceId: 1,
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "calling credential-gated tool" }],
          api: "responses",
          provider: "openai",
          model: "gpt-5.3",
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          timestamp: 2,
          stopReason: "toolUse",
        },
      ],
      errorMessage: "plugin auth pause",
      promptSaved: true,
    });

    expect(authSessionRecord).toMatchObject({
      state: "paused",
      sliceId: 2,
      resumeReason: "auth",
      piMessages: safeBoundary,
    });
    // The stored boundary does not hold the prompt that the tail claimed.
    expect(authSessionRecord?.promptSaved).toBeUndefined();

    await expect(
      getTurnRecord(app, "conversation-auth-tail", "turn-auth-tail"),
    ).resolves.toMatchObject({
      state: "paused",
      piMessages: safeBoundary,
    });
  });

  it("creates auth-pause records before a prompt checkpoint", async () => {
    const { loadTurnCheckpoint, saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");

    const authRecord = await saveTurnCheckpoint(app, {
      maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
      source: createWebSource("conversation-auth-empty"),
      mode: "paused",
      reason: "auth",
      conversationId: "conversation-auth-empty",
      turnId: "turn-auth-empty",
      sliceId: 1,
      messages: [],
      errorMessage: "auth pause",
    });

    expect(authRecord).toMatchObject({
      conversationId: "conversation-auth-empty",
      turnId: "turn-auth-empty",
      state: "paused",
      piMessages: [],
      resumeReason: "auth",
    });
    await expect(
      loadTurnCheckpoint(app, {
        conversationId: "conversation-auth-empty",
        turnId: "turn-auth-empty",
      }),
    ).resolves.toMatchObject({
      resumed: true,
      sliceId: 2,
    });

    // An earlier turn left its reply at the tail of committed history. The
    // pause keeps that history whole, so it commits without a branch.
    const committedHistory = [
      userMessage("earlier question"),
      assistantMessage("earlier reply", 2),
    ];
    await upsertTurnRecord(app, {
      source: createWebSource("conversation-auth-history"),
      conversationId: "conversation-auth-history",
      turnId: "turn-earlier",
      sliceId: 1,
      state: "completed",
      piMessages: committedHistory,
    });
    await expect(
      saveTurnCheckpoint(app, {
        maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
        source: createWebSource("conversation-auth-history"),
        mode: "paused",
        reason: "auth",
        conversationId: "conversation-auth-history",
        turnId: "turn-auth-history",
        sliceId: 1,
        messages: committedHistory,
        beforePrompt: true,
        errorMessage: "auth pause",
      }),
    ).resolves.toMatchObject({
      state: "paused",
      piMessages: committedHistory,
      resumeReason: "auth",
    });

    await expect(
      saveTurnCheckpoint(app, {
        maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
        source: createWebSource("conversation-timeout-empty"),
        mode: "paused",
        reason: "timeout",
        conversationId: "conversation-timeout-empty",
        turnId: "turn-timeout-empty",
        sliceId: 1,
        messages: [],
        errorMessage: "timeout",
      }),
    ).resolves.toBeUndefined();

    await expect(
      getTurnRecord(app, "conversation-timeout-empty", "turn-timeout-empty"),
    ).resolves.toBeUndefined();
  });

  it("retries and surfaces completed session persistence failures", async () => {
    const getTurnRecord = vi.fn(async () => {
      throw new Error("state adapter unavailable");
    });
    vi.doMock("@/chat/task-execution/turn-cursor", () => ({
      getTurnRecord,
      upsertTurnRecord: vi.fn(),
    }));
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-1"),
        mode: "completed",
        conversationId: "conversation-1",
        turnId: "turn-1",
        sliceId: 1,
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: "help me" }],
            timestamp: 1,
          },
        ],
      }),
    ).rejects.toThrow("state adapter unavailable");
    expect(getTurnRecord).toHaveBeenCalledTimes(3);
  });

  it("retries the same completed totals without double-counting", async () => {
    const getTurnRecord = vi.fn(async () => ({
      conversationId: "conversation-1",
      sessionId: "turn-1",
      sliceId: 2,
      state: "paused",
      piMessages: [],
      piMessageProvenance: [],
      cumulativeDurationMs: 1_000,
      cumulativeUsage: { inputTokens: 10 },
    }));
    const upsertTurnRecord = vi
      .fn()
      .mockRejectedValueOnce(new Error("summary append failed"))
      .mockRejectedValueOnce(new Error("summary append failed"))
      .mockResolvedValue(undefined);
    vi.doMock("@/chat/task-execution/turn-cursor", () => ({
      getTurnRecord,
      upsertTurnRecord,
    }));
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");

    await saveTurnCheckpoint(app, {
      source: createWebSource("conversation-1"),
      mode: "completed",
      conversationId: "conversation-1",
      turnId: "turn-1",
      durationMs: 500,
      usage: { inputTokens: 5 },
      messages: [userMessage("done")],
    });

    expect(getTurnRecord).toHaveBeenCalledTimes(1);
    expect(upsertTurnRecord).toHaveBeenCalledTimes(3);
    for (const [, target] of upsertTurnRecord.mock.calls) {
      expect(target).toMatchObject({
        cumulativeDurationMs: 1_500,
        cumulativeUsage: { inputTokens: 15 },
      });
    }
  });

  it("keeps runtime context in completed model history", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");

    await saveTurnCheckpoint(app, {
      source: createWebSource("conversation-completed"),
      mode: "completed",
      conversationId: "conversation-completed",
      turnId: "turn-completed",
      sliceId: 1,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "<runtime-turn-context>\nstale\n</runtime-turn-context>",
            },
            { type: "text", text: "actual request" },
          ],
          timestamp: 1,
        } as PiMessage,
        assistantMessage("done", 2),
      ],
    });

    await expect(
      getTurnRecord(app, "conversation-completed", "turn-completed"),
    ).resolves.toMatchObject({
      state: "completed",
      piMessages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "<runtime-turn-context>\nstale\n</runtime-turn-context>",
            },
            { type: "text", text: "actual request" },
          ],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "done" }],
        },
      ],
    });
  });

  it("commits dispatch outcome and delivery receipt with terminal state", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");

    await saveTurnCheckpoint(app, {
      mode: "completed",
      conversationId: "agent-dispatch:dispatch_atomic",
      turnId: "dispatch:dispatch_atomic",
      sliceId: 4,
      messages: [userMessage("done")],
      destination: SLACK_DESTINATION,
      dispatchId: "dispatch_atomic",
      dispatchOutcome: "failed",
      resultMessageId: "1700000000.002",
      source: SLACK_SOURCE,
      surface: "api",
    });

    await expect(
      getTurnRecord(
        app,
        "agent-dispatch:dispatch_atomic",
        "dispatch:dispatch_atomic",
      ),
    ).resolves.toMatchObject({
      dispatchId: "dispatch_atomic",
      dispatchOutcome: "failed",
      resultMessageId: "1700000000.002",
      sliceId: 4,
      state: "completed",
    });
  });

  it("stores running records only at continuable message boundaries", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");
    const userBoundary: PiMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "help me" }],
        timestamp: 1,
      },
    ];
    const unsafeAssistantBoundary: PiMessage[] = [
      ...userBoundary,
      assistantMessage("working", 2),
    ];
    const toolResultBoundary: PiMessage[] = [
      ...unsafeAssistantBoundary,
      {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "bash",
        content: [{ type: "text", text: "ok" }],
        isError: false,
        timestamp: 3,
      } as PiMessage,
    ];

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-1"),
        mode: "running",
        conversationId: "conversation-1",
        turnId: "turn-1",
        sliceId: 1,
        messages: userBoundary,
      }),
    ).resolves.toBeTruthy();

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-1"),
        mode: "running",
        conversationId: "conversation-1",
        turnId: "turn-1",
        sliceId: 1,
        messages: unsafeAssistantBoundary,
      }),
    ).resolves.toBeUndefined();

    let sessionRecord = await getTurnRecord(app, "conversation-1", "turn-1");
    expect(sessionRecord).toMatchObject({
      state: "running",
      piMessages: userBoundary,
    });

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-1"),
        mode: "running",
        conversationId: "conversation-1",
        turnId: "turn-1",
        sliceId: 1,
        messages: toolResultBoundary,
      }),
    ).resolves.toBeTruthy();

    sessionRecord = await getTurnRecord(app, "conversation-1", "turn-1");
    expect(sessionRecord).toMatchObject({
      state: "running",
      piMessages: toolResultBoundary,
    });
  });

  it("reports running record storage failures", async () => {
    vi.doMock("@/chat/task-execution/turn-cursor", async (importOriginal) => {
      const actual =
        await importOriginal<
          typeof import("@/chat/task-execution/turn-cursor")
        >();
      return {
        ...actual,
        upsertTurnRecord: vi.fn(async () => {
          throw new Error("storage unavailable");
        }),
      };
    });
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-storage-failure"),
        mode: "running",
        conversationId: "conversation-storage-failure",
        turnId: "turn-storage-failure",
        sliceId: 1,
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: "help me" }],
            timestamp: 1,
          },
        ],
      }),
    ).resolves.toBeUndefined();
  });

  it("rejects true history branches without reporting a running-session exception", async () => {
    const logException = vi.fn();
    vi.doMock("@/chat/logging", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/chat/logging")>();
      return { ...actual, logException };
    });
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const committedUser = userMessage("committed");
    const staleUser = userMessage("stale");

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-stale-checkpoint"),
        mode: "running",
        conversationId: "conversation-stale-checkpoint",
        turnId: "turn-stale-checkpoint",
        sliceId: 1,
        messages: [committedUser],
      }),
    ).resolves.toBeTruthy();
    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-stale-checkpoint"),
        mode: "running",
        conversationId: "conversation-stale-checkpoint",
        turnId: "turn-stale-checkpoint",
        sliceId: 1,
        messages: [staleUser],
      }),
    ).resolves.toBeUndefined();

    expect(logException).not.toHaveBeenCalled();
  });

  it("checks a checkpoint against history written after its turn record was read", async () => {
    const { getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { loadConversationProjection, recordAuthorizationCompleted } =
      await import("@/chat/conversations/projection");
    const { getConversationEventStore } = await import("@/chat/db");
    const conversationId = "conversation-stale-read";
    const turnId = "turn-stale-read";
    const request = userMessage("help me");
    const reply = assistantMessage("done", request.timestamp + 1);
    const summary = userMessage("summary");
    const followup = userMessage("follow up");
    const save = (
      piMessages: PiMessage[],
      read: Awaited<ReturnType<typeof getTurnRecord>>,
    ) =>
      upsertTurnRecord(app, {
        source: createWebSource(conversationId),
        conversationId,
        turnId,
        sliceId: 1,
        state: "running",
        piMessages,
        storedProjection: read?.storedProjection,
      });

    await save([request], undefined);
    const read = await getTurnRecord(app, conversationId, turnId);
    // Another writer adds model history after the checkpoint read its record.
    await recordAuthorizationCompleted({
      conversationId,
      kind: "mcp",
      provider: "notion",
      actorId: "U123",
      authorizationId: "authorization-stale-read",
    });
    const [, authObservation] = (
      await loadConversationProjection({ conversationId })
    ).messages;

    await expect(save([request], read)).rejects.toThrow(
      "changed before its committed boundary",
    );
    await expect(
      save([request, authObservation!, reply], read),
    ).resolves.toMatchObject({ piMessages: [request, authObservation, reply] });

    // A history replacement after the read makes the commit read the new
    // history version.
    await getConversationEventStore().replaceHistory(conversationId, {
      createdAtMs: summary.timestamp,
      data: {
        type: "compaction",
        modelId: "test/model",
        replacementHistory: [
          { item: historyItemFromPiMessage(summary, { authority: "context" }) },
        ],
      },
    });
    await expect(
      save([request, authObservation!, reply, followup], read),
    ).rejects.toThrow("changed before its committed boundary");
    await expect(save([summary, followup], read)).resolves.toMatchObject({
      piMessages: [summary, followup],
    });
  });

  it("keeps a completed turn completed when a late worker saves progress", async () => {
    const logException = vi.fn();
    vi.doMock("@/chat/logging", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/chat/logging")>();
      return { ...actual, logException };
    });
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");
    const committed = [userMessage("done")];
    const late = [...committed, userMessage("late")];

    await saveTurnCheckpoint(app, {
      source: createWebSource("conversation-late-worker"),
      mode: "completed",
      conversationId: "conversation-late-worker",
      turnId: "turn-late-worker",
      sliceId: 1,
      messages: committed,
    });
    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-late-worker"),
        mode: "running",
        conversationId: "conversation-late-worker",
        turnId: "turn-late-worker",
        sliceId: 1,
        messages: late,
      }),
    ).resolves.toBeUndefined();
    await expect(
      saveTurnCheckpoint(app, {
        maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
        source: createWebSource("conversation-late-worker"),
        mode: "paused",
        reason: "timeout",
        conversationId: "conversation-late-worker",
        turnId: "turn-late-worker",
        sliceId: 1,
        messages: late,
      }),
    ).resolves.toBeUndefined();

    await expect(
      getTurnRecord(app, "conversation-late-worker", "turn-late-worker"),
    ).resolves.toMatchObject({ piMessages: committed, state: "completed" });
    expect(logException).not.toHaveBeenCalled();
  });

  it("appends after in-place assistant envelope mutations on committed messages", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");
    const user = userMessage("help me");
    user.timestamp = 1;
    const assistantWithTools = {
      ...assistantMessage("working", 2),
      content: [
        { type: "text", text: "working" },
        {
          type: "toolCall",
          id: "call-1",
          name: "bash",
          arguments: { command: "echo ok" },
        },
      ],
      stopReason: "toolUse",
    } as PiMessage;
    const toolResult = {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "bash",
      content: [{ type: "text", text: "ok" }],
      isError: false,
      timestamp: 3,
    } as PiMessage;
    const nextUser = userMessage("thanks");
    nextUser.timestamp = 4;

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-mutated-prefix"),
        mode: "running",
        conversationId: "conversation-mutated-prefix",
        turnId: "turn-mutated-prefix",
        sliceId: 1,
        messages: [user, assistantWithTools, toolResult],
      }),
    ).resolves.toBeTruthy();

    const mutatedAssistant = {
      ...assistantWithTools,
      usage: {
        ...(assistantWithTools as { usage?: Record<string, number> }).usage,
        output: 42,
        totalTokens: 42,
      },
    } as PiMessage;

    await expect(
      saveTurnCheckpoint(app, {
        source: createWebSource("conversation-mutated-prefix"),
        mode: "running",
        conversationId: "conversation-mutated-prefix",
        turnId: "turn-mutated-prefix",
        sliceId: 1,
        messages: [user, mutatedAssistant, toolResult, nextUser],
      }),
    ).resolves.toBeTruthy();

    // Append-only: durable identity lets the suffix commit, but the already
    // committed assistant envelope is not rewritten when Pi mutates usage.
    await expect(
      getTurnRecord(app, "conversation-mutated-prefix", "turn-mutated-prefix"),
    ).resolves.toMatchObject({
      state: "running",
      piMessages: [user, assistantWithTools, toolResult, nextUser],
    });
  });

  it("promotes the latest running record when timeout capture has no messages", async () => {
    const { saveTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getTurnRecord } = await import("@/chat/task-execution/turn-cursor");
    const messages: PiMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "help me" }],
        timestamp: 1,
      },
    ];

    await saveTurnCheckpoint(app, {
      source: createWebSource("conversation-1"),
      mode: "running",
      conversationId: "conversation-1",
      turnId: "turn-1",
      sliceId: 1,
      messages,
    });

    await saveTurnCheckpoint(app, {
      maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
      source: SLACK_SOURCE,
      mode: "paused",
      reason: "timeout",
      conversationId: "conversation-1",
      turnId: "turn-1",
      sliceId: 1,
      messages: [],
      errorMessage: "provider stream interrupted",
    });

    const sessionRecord = await getTurnRecord(app, "conversation-1", "turn-1");
    expect(sessionRecord).toMatchObject({
      state: "paused",
      resumeReason: "timeout",
      sliceId: 2,
      piMessages: messages,
    });
  });

  it("rejects an implicit branch from committed agent history", async () => {
    const { upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const user: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "help me" }],
      timestamp: 1,
    };
    const unsafeAssistant = assistantMessage("not committed", 2);
    await upsertTurnRecord(app, {
      source: createWebSource("conversation-branch"),
      conversationId: "conversation-branch",
      turnId: "turn-branch",
      sliceId: 1,
      state: "running",
      piMessages: [user, unsafeAssistant],
    });
    await expect(
      upsertTurnRecord(app, {
        source: createWebSource("conversation-branch"),
        conversationId: "conversation-branch",
        turnId: "turn-branch",
        sliceId: 2,
        state: "paused",
        piMessages: [user],
        resumeReason: "timeout",
      }),
    ).rejects.toThrow("changed before its committed boundary");
  });

  it("keeps older turn records pinned to their committed projection after reset", async () => {
    const { failTurnRecord, getTurnRecord, upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { loadConversationProjection } =
      await import("@/chat/conversations/projection");
    const { getConversationEventStore } = await import("@/chat/db");
    const oldRequest: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "old request" }],
      timestamp: 1,
    };
    const newRequest: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "new request" }],
      timestamp: 2,
    };
    const newFollowup = assistantMessage("new followup", 3);

    const oldRecord = await upsertTurnRecord(app, {
      source: createWebSource("conversation-projection-pin"),
      conversationId: "conversation-projection-pin",
      turnId: "turn-old",
      sliceId: 1,
      state: "paused",
      resumeReason: "timeout",
      piMessages: [oldRequest],
    });
    await getConversationEventStore().replaceHistory(
      "conversation-projection-pin",
      {
        createdAtMs: 2,
        data: {
          type: "compaction",
          modelId: "test/model",
          replacementHistory: [
            {
              item: historyItemFromPiMessage(newRequest, {
                authority: "context",
              }),
            },
          ],
        },
      },
    );
    await upsertTurnRecord(app, {
      source: createWebSource("conversation-projection-pin"),
      conversationId: "conversation-projection-pin",
      turnId: "turn-new",
      sliceId: 1,
      state: "completed",
      piMessages: [newRequest, newFollowup],
    });

    await expect(
      getTurnRecord(app, "conversation-projection-pin", "turn-old"),
    ).resolves.toMatchObject({
      piMessages: [oldRequest],
    });

    await failTurnRecord(app, {
      conversationId: "conversation-projection-pin",
      turnId: "turn-old",
      expectedVersion: oldRecord.version,
      errorMessage: "stale timeout callback",
    });

    expect(
      (
        await loadConversationProjection({
          conversationId: "conversation-projection-pin",
        })
      ).messages,
    ).toEqual([newRequest, newFollowup]);
  });

  it("resumes an unfinished turn from a committed history replacement", async () => {
    const { loadTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const { getConversationEventStore } = await import("@/chat/db");
    const conversationId = "conversation-replacement-resume";
    const turnId = "turn-replacement-resume";
    const staleRuntimeContext =
      "<runtime-turn-context>stale runtime context</runtime-turn-context>";
    const oldRequest: PiMessage = {
      role: "user",
      content: [
        { type: "text", text: staleRuntimeContext },
        { type: "text", text: "old request" },
      ],
      timestamp: 1,
    };
    const replacementSummary: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "continue from the compaction summary" }],
      timestamp: 2,
    };

    await upsertTurnRecord(app, {
      source: createWebSource(conversationId),
      conversationId,
      turnId: turnId,
      sliceId: 1,
      state: "paused",
      resumeReason: "yield",
      piMessages: [oldRequest],
    });
    await getConversationEventStore().replaceHistory(conversationId, {
      createdAtMs: 2,
      data: {
        type: "compaction",
        modelId: "openai/gpt-5.6-sol",
        replacementHistory: [
          {
            item: historyItemFromPiMessage(replacementSummary, {
              authority: "context",
            }),
          },
        ],
      },
    });

    await expect(
      loadTurnCheckpoint(app, { conversationId, turnId }),
    ).resolves.toMatchObject({
      resumed: true,
      record: {
        piMessages: [replacementSummary],
      },
    });
  });

  it("ignores model context left in an old turn cursor", async () => {
    const { loadTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { getStateAdapter } = await import("@/chat/state/adapter");
    const { turnCursorKey } =
      await import("@/chat/task-execution/turn-cursor-keys");
    const { upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const conversationId = "conversation-old-context-resume";
    const turnId = "turn-old-context-resume";
    const instruction: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "finish the current request" }],
      timestamp: 2,
    };
    const followup: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "continue" }],
      timestamp: 3,
    };

    await upsertTurnRecord(app, {
      source: createWebSource(conversationId),
      conversationId,
      turnId,
      sliceId: 1,
      state: "paused",
      resumeReason: "yield",
      piMessages: [instruction],
    });
    const state = getStateAdapter();
    const key = turnCursorKey(conversationId, turnId);
    const stored = await state.get(key);
    await state.set(
      key,
      {
        ...(stored as Record<string, unknown>),
        runtimeContext: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "<runtime-turn-context>old context</runtime-turn-context>",
              },
            ],
            timestamp: 1,
          },
        ],
      },
      60_000,
    );

    const resumed = await loadTurnCheckpoint(app, { conversationId, turnId });

    expect(resumed).toMatchObject({
      resumed: true,
      record: { piMessages: [instruction] },
    });
    await expect(
      upsertTurnRecord(app, {
        source: createWebSource(conversationId),
        conversationId,
        turnId,
        sliceId: 2,
        state: "paused",
        resumeReason: "yield",
        piMessages: [instruction, followup],
      }),
    ).resolves.toMatchObject({ piMessages: [instruction, followup] });
  });

  it("restores mid-run AGENTS context at its causal position", async () => {
    const { loadTurnCheckpoint } =
      await import("@/chat/task-execution/checkpoint");
    const { upsertTurnRecord } =
      await import("@/chat/task-execution/turn-cursor");
    const instruction: PiMessage = {
      role: "user",
      content: [{ type: "text", text: "start the request" }],
      timestamp: 1,
    };
    const agents = buildAgentsInstructionsMessage({
      directory: "/vercel/sandbox/repo",
      text: "Use the repository formatter.",
      timestamp: 3,
    });
    const assistant = assistantMessage("continued after instructions", 4);

    await upsertTurnRecord(app, {
      source: createWebSource("conversation-agents-order-resume"),
      conversationId: "conversation-agents-order-resume",
      turnId: "turn-agents-order-resume",
      sliceId: 1,
      state: "paused",
      resumeReason: "yield",
      piMessages: [instruction, agents, assistant],
    });

    const resumed = await loadTurnCheckpoint(app, {
      conversationId: "conversation-agents-order-resume",
      turnId: "turn-agents-order-resume",
    });

    expect(resumed.record?.piMessages).toEqual([
      instruction,
      agents,
      assistant,
    ]);
  });
});
