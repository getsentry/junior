import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import { createCacheWarmingRecorder } from "@/chat/cache-warming/recorder";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import { WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import {
  commitMessages,
  loadConversationProjection,
} from "@/chat/conversations/projection";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { PiMessage } from "@/chat/pi/messages";
import { getAgentBackgroundCompactionMarkTokens } from "@/chat/services/context-budget";
import { textCharsForTokens } from "@/chat/services/token-estimate";
import { createTurn, TURN_PRIORITY } from "@/core/turn/state";
import { juniorIdentities, juniorTurnInbox, juniorTurns } from "@/db/schema";
import { mockTitleModel } from "../../fixtures/title-model";
import { useAppContext } from "../../fixtures/app-context";
import {
  scheduledWarmup,
  sentCacheWarmups,
  type QueuedApp,
} from "../../fixtures/cache-warming-idle";
import { useInProcessQueue } from "../../fixtures/in-process-queue";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
// Each test's app sends its cache warming messages to its own queue.
const testApp = (): QueuedApp => ({ ...baseApp(), queue: queue() });

const MINUTE = 60_000;
const GAPS_KEY = "junior:cache_warming:gaps:user:1:none";
const model = resolveGatewayModel("anthropic/claude-opus-5.5");
// The mark reads the config of the test's app context.
const markTokens = () =>
  getAgentBackgroundCompactionMarkTokens(
    model.id,
    testApp().config.bot.contextWindowTokens,
  );
const context: Context = {
  systemPrompt: "Answer the person.",
  messages: [{ role: "user", content: "Hi.", timestamp: 1 }],
};
// Random text does not compress, so its snapshot is over the size limit.
const unstorableContext: Context = {
  ...context,
  messages: [
    {
      role: "user",
      content: randomBytes(1_200_000).toString("base64"),
      timestamp: 1,
    },
  ],
};
const definitionsKey = { platform: "local", mode: "conversation" } as const;
// The summary replaces this tool result, which is over the compaction
// threshold on its own.
const OVERSIZED_TEXT = "x".repeat(1_600_000);
const SUMMARY = "The person asked for the deploy checksum of build 7421.";
// A summary at 30% of the prefix: a write of it costs more than a few reads
// of the full prefix.
const longSummary = () =>
  `${SUMMARY} ${"z".repeat(textCharsForTokens(0.3 * markTokens()))}`;

function assistant(text: string, timestamp: number): PiMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: model.id,
    usage: {},
    stopReason: "stop",
    timestamp,
  } as PiMessage;
}

const history: PiMessage[] = [
  {
    role: "user",
    content: [
      {
        type: "text",
        text: "<current-instruction>Find build 7421.</current-instruction>",
      },
    ],
    timestamp: 1,
  } as PiMessage,
  {
    ...assistant("", 2),
    content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: {} }],
    stopReason: "toolUse",
  } as PiMessage,
  {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: OVERSIZED_TEXT }],
    isError: false,
    timestamp: 3,
  } as PiMessage,
  assistant("Found build 7421.", 4),
];

// Commit the Turn's history, and the background summary fact that the Turn
// left: a ready summary, or a request that still runs.
async function commitTurn(
  conversationId: string,
  summary: "ready" | "running",
  summaryText = SUMMARY,
) {
  const committed = await commitMessages(testApp(), {
    conversationId,
    messages: history,
  });
  const fact = {
    markSeq: committed.committedSeq,
    historyVersion: committed.historyVersion,
    modelId: model.id,
  };
  await testApp().stores.events.append(conversationId, [
    {
      createdAtMs: Date.now(),
      data:
        summary === "ready"
          ? {
              type: "compaction_prepared",
              ...fact,
              outcome: "ready",
              summary: summaryText,
            }
          : { type: "compaction_requested", ...fact },
    },
  ]);
}

// End the Turn with a model call whose cached prefix is at the mark, like
// one agent run does.
async function endTurn(conversationId: string, requestContext = context) {
  const recorder = createCacheWarmingRecorder(
    testApp(),
    conversationId,
    {
      userActor: true,
      idleNeedsPendingWork: turnBehavior({
        kind: "thread",
        hasParent: false,
        personInput: true,
      }).idleNeedsPendingWork,
    },
    definitionsKey,
  );
  void recorder.wrap((() => undefined) as never)(model, requestContext, {});
  const reply: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "Done." }],
    api: "anthropic-messages",
    provider: "vercel-ai-gateway",
    model: model.id,
    usage: {
      input: 10,
      output: 10,
      cacheRead: markTokens(),
      cacheWrite: 0,
      totalTokens: markTokens() + 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 5,
  };
  await recorder.record(reply);
}

async function recordGaps(gapMs: number) {
  for (let i = 0; i < 20; i++) {
    await testApp().state.appendToList(GAPS_KEY, gapMs);
  }
}

const scheduledWarmups = () =>
  sentCacheWarmups(testApp()).filter(
    ({ message }) => message.kind === "warmup",
  );

// Open a core Turn of the Conversation, with one input, in `state`.
async function openCoreTurn(
  conversationId: string,
  state: "queued" | "running" | "waiting",
) {
  const db = testApp().sql;
  await db
    .db()
    .insert(juniorIdentities)
    .values({
      createdAt: new Date(),
      id: "identity:actor",
      kind: "user",
      provider: "slack",
      providerSubjectId: "U123",
      providerTenantId: "T123",
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
  const { turnId } = await createTurn(
    { executor: db },
    { conversationId, priority: TURN_PRIORITY.normal },
  );
  const inputId = randomUUID();
  await db
    .db()
    .insert(juniorTurnInbox)
    .values({
      id: inputId,
      conversationId,
      turnId,
      delivery: "defer",
      actorIdentityId: "identity:actor",
      groupKey: "group:actor",
      source: {
        kind: "slack",
        teamId: "T123",
        channelId: "C123",
        visibility: "public",
      },
      payload: { text: "And the checksum?" },
      idempotencyKey: `slack-event:${inputId}`,
      sentAt: new Date(),
    });
  // The fields that the row's checks require in each state.
  const fields = {
    queued: {},
    running: {
      leaseOwner: "worker",
      leaseExpiresAt: new Date(Date.now() + 60_000),
    },
    waiting: {
      waitReasons: ["auth"],
      waitUntil: new Date(Date.now() + 60_000),
      waitKind: "tool_call" as const,
    },
  }[state];
  await db
    .db()
    .update(juniorTurns)
    .set({ state, ...fields })
    .where(eq(juniorTurns.id, turnId));
}

// Run the first warmup of an idle period at the end of a Turn with a ready
// summary, and return the warmup requests that it sent. `beforeWarmup` runs
// just before the warmup.
async function runFirstWarmup(
  conversationId: string,
  summaryText: string,
  requestContext = context,
  beforeWarmup?: () => Promise<void>,
) {
  const warmupRequests: unknown[] = [];
  mockTitleModel("", {
    cacheReadTokens: markTokens(),
    onRequest: (request) => warmupRequests.push(request),
  });
  await commitTurn(conversationId, "ready", summaryText);
  vi.useFakeTimers({ toFake: ["Date"] });
  await endTurn(conversationId, requestContext);
  const warmup = scheduledWarmup(testApp());
  vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
  await beforeWarmup?.();
  await runCacheWarmup(testApp(), warmup);
  return warmupRequests;
}

const historyText = async (conversationId: string) =>
  JSON.stringify(
    (await loadConversationProjection(testApp(), { conversationId })).messages,
  );

describe("cache warming compaction on idle", () => {
  afterEach(async () => {
    vi.useRealTimers();
    const state = testApp().state;
    await state.delete(GAPS_KEY);
    await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
  });

  it("swaps a ready background summary in when the cache is about to expire, and sends no warmup", async () => {
    const conversationId = "local:test:idle-compaction-ready";
    // People in this segment reply after 30 minutes: many warmups of the
    // full prefix cost more than one write of the summary.
    await recordGaps(30 * MINUTE);

    const warmupRequests = await runFirstWarmup(conversationId, SUMMARY);

    // The person who returns reads the summary, not the full tool result.
    const text = await historyText(conversationId);
    expect(text).toContain(SUMMARY);
    expect(text).not.toContain(OVERSIZED_TEXT.slice(0, 100));
    expect(warmupRequests).toEqual([]);
    // The idle period stops: no next warmup of the old prefix.
    expect(scheduledWarmups()).toHaveLength(1);
  });

  // Main's idle check sees only main's Runs, so a core Turn must keep the
  // swap from rewriting the History that it reads.
  it.for(["queued", "running", "waiting"] as const)(
    "keeps the history while a %s core Turn is open, and warms instead",
    async (state) => {
      const conversationId = `local:test:idle-compaction-core-${state}`;
      await recordGaps(30 * MINUTE);
      const events = testApp().stores.events;
      let version: number | undefined;

      const warmupRequests = await runFirstWarmup(
        conversationId,
        SUMMARY,
        context,
        async () => {
          await openCoreTurn(conversationId, state);
          version = await events.loadCurrentHistoryVersion(conversationId);
        },
      );

      expect(await events.loadCurrentHistoryVersion(conversationId)).toBe(
        version,
      );
      expect(await historyText(conversationId)).toContain(
        OVERSIZED_TEXT.slice(0, 100),
      );
      expect(warmupRequests).toHaveLength(1);
    },
  );

  it("keeps the history when a core Turn opens while the swap prepares", async () => {
    const conversationId = "local:test:idle-compaction-core-opens";
    await recordGaps(30 * MINUTE);
    const events = testApp().stores.events;
    const query = events.query.bind(events);
    // The swap reads the prepared summary after the idle check.
    const spy = vi
      .spyOn(events, "query")
      .mockImplementation(async (id, options) => {
        if (options?.types?.includes("compaction_prepared")) {
          spy.mockRestore();
          await openCoreTurn(conversationId, "queued");
        }
        return query(id, options);
      });
    let version: number | undefined;

    await runFirstWarmup(conversationId, SUMMARY, context, async () => {
      version = await events.loadCurrentHistoryVersion(conversationId);
    });

    expect(await events.loadCurrentHistoryVersion(conversationId)).toBe(
      version,
    );
    expect(await historyText(conversationId)).toContain(
      OVERSIZED_TEXT.slice(0, 100),
    );
  });

  it("warms the full prefix and keeps the history when a return before the next warmup is likely", async () => {
    const conversationId = "local:test:idle-compaction-deferred";
    await recordGaps(6 * MINUTE);

    const warmupRequests = await runFirstWarmup(conversationId, longSummary());

    expect(warmupRequests).toHaveLength(1);
    expect(await historyText(conversationId)).toContain(
      OVERSIZED_TEXT.slice(0, 100),
    );
    // The next warmup chooses again.
    expect(scheduledWarmups()).toHaveLength(2);
  });

  it("stops with no warmup and no swap when the return likely reads the current cache", async () => {
    const conversationId = "local:test:idle-compaction-stopped";
    // Returns land before the current cache expires.
    await recordGaps(4.5 * MINUTE);

    const warmupRequests = await runFirstWarmup(conversationId, longSummary());

    expect(warmupRequests).toEqual([]);
    expect(await historyText(conversationId)).toContain(
      OVERSIZED_TEXT.slice(0, 100),
    );
    expect(scheduledWarmups()).toHaveLength(1);
  });

  it("compacts on idle when the request snapshot is too large to store", async () => {
    const conversationId = "local:test:idle-compaction-unstored";
    // Returns likely come before the next warmup, but no warmup can be sent.
    await recordGaps(6 * MINUTE);

    const warmupRequests = await runFirstWarmup(
      conversationId,
      longSummary(),
      unstorableContext,
    );

    expect(await historyText(conversationId)).toContain(SUMMARY);
    expect(warmupRequests).toEqual([]);
    expect(scheduledWarmups()).toHaveLength(1);
  });

  it("stops with no warmup when the request snapshot is too large to store and no summary is ready", async () => {
    const conversationId = "local:test:idle-compaction-unstored-running";
    await recordGaps(30 * MINUTE);
    const warmupRequests: unknown[] = [];
    mockTitleModel("", {
      cacheReadTokens: markTokens(),
      onRequest: (request) => warmupRequests.push(request),
    });
    await commitTurn(conversationId, "running");
    vi.useFakeTimers({ toFake: ["Date"] });
    await endTurn(conversationId, unstorableContext);
    const warmup = scheduledWarmup(testApp());

    vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
    await runCacheWarmup(testApp(), warmup);

    expect(warmupRequests).toEqual([]);
    expect(await historyText(conversationId)).toContain(
      OVERSIZED_TEXT.slice(0, 100),
    );
    expect(scheduledWarmups()).toHaveLength(1);
  });

  it("warms the full prefix while the background summary still runs", async () => {
    const conversationId = "local:test:idle-compaction-running";
    await recordGaps(8 * MINUTE);
    const warmupRequests: unknown[] = [];
    mockTitleModel("", {
      cacheReadTokens: markTokens(),
      onRequest: (request) => warmupRequests.push(request),
    });
    await commitTurn(conversationId, "running");
    vi.useFakeTimers({ toFake: ["Date"] });
    await endTurn(conversationId);
    const warmup = scheduledWarmup(testApp());

    vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
    await runCacheWarmup(testApp(), warmup);

    expect(warmupRequests).toHaveLength(1);
    expect(await historyText(conversationId)).toContain(
      OVERSIZED_TEXT.slice(0, 100),
    );
  });
});
