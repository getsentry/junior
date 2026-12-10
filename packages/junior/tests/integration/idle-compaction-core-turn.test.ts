import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { createCacheWarmingRecorder } from "@/chat/cache-warming/recorder";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import { WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import {
  commitMessages,
  loadConversationProjection,
} from "@/conversations/projection";
import { turnBehavior } from "@/conversations/kind-behavior";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { PiMessage } from "@/core/model/pi-messages";
import { getAgentBackgroundCompactionMarkTokens } from "@/chat/services/context-budget";
import type { ToolDefinition } from "@/core/tool";
import { findOpenTurns } from "@/core/turn/state";
import { setModelReplies } from "../fixtures/ai-emulator";
import { useAppContext } from "../fixtures/app-context";
import {
  scheduledWarmup,
  type QueuedApp,
} from "../fixtures/cache-warming-idle";
import { useInProcessQueue } from "../fixtures/in-process-queue";
import { createAssistantMessage } from "../fixtures/model-stream";
import { hasJuniorPostgresTestDatabase, useDatabase } from "../fixtures/sql";
import { mockTitleModel } from "../fixtures/title-model";
import { signInCallReply, waitTool } from "../fixtures/turn-engine";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
// Cache warming sends to the test's queue; the Turn harness has its own.
const testApp = (): QueuedApp => ({ ...baseApp(), queue: queue() });

const GAPS_KEY = "junior:cache_warming:gaps:user:1:none";
const model = resolveGatewayModel("anthropic/claude-opus-5.5");
const markTokens = () =>
  getAgentBackgroundCompactionMarkTokens(
    model.id,
    testApp().config.bot.contextWindowTokens,
  );
// The summary replaces this tool result, which is over the compaction
// threshold on its own.
const OVERSIZED_TEXT = "x".repeat(1_600_000);
const SUMMARY = "The person asked for the deploy checksum of build 7421.";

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
    content: [{ type: "text", text: "Find build 7421." }],
    timestamp: 1,
  } as PiMessage,
  {
    ...assistant("", 2),
    content: [{ type: "toolCall", id: "call-0", name: "bash", arguments: {} }],
    stopReason: "toolUse",
  } as PiMessage,
  {
    role: "toolResult",
    toolCallId: "call-0",
    toolName: "bash",
    content: [{ type: "text", text: OVERSIZED_TEXT }],
    isError: false,
    timestamp: 3,
  } as PiMessage,
  assistant("Found build 7421.", 4),
];

let harness: TurnHarness;

async function startHarness(tools: ToolDefinition[] = []) {
  harness = await createTurnHarness(testApp(), { tools });
  onTestFinished(() => harness.close());
  return harness.conversationId;
}

// An idle Conversation at the mark: a ready background summary, an ended
// model call, and people who come back after 30 minutes, so the first
// warmup picks the swap. A core Turn whose step runs after this compacts
// the History itself, so the open Turns get here first.
async function endIdleTurn(conversationId: string) {
  const app = testApp();
  for (let i = 0; i < 20; i++) {
    await app.state.appendToList(GAPS_KEY, 30 * 60_000);
  }
  onTestFinished(() => app.state.delete(GAPS_KEY));
  // Main commits the History that it read, plus its new messages.
  const { messages } = await loadConversationProjection(app, {
    conversationId,
  });
  const committed = await commitMessages(app, {
    conversationId,
    messages: [...messages, ...history],
  });
  await app.stores.events.append(conversationId, [
    {
      createdAtMs: Date.now(),
      data: {
        type: "compaction_prepared",
        markSeq: committed.committedSeq,
        historyVersion: committed.historyVersion,
        modelId: model.id,
        outcome: "ready",
        summary: SUMMARY,
      },
    },
  ]);
  const recorder = createCacheWarmingRecorder(
    app,
    conversationId,
    {
      userActor: true,
      idleNeedsPendingWork: turnBehavior({
        kind: "thread",
        hasParent: false,
        personInput: true,
      }).idleNeedsPendingWork,
      engine: "core",
    },
    { platform: "local", mode: "conversation" },
  );
  const context = {
    systemPrompt: "Answer the person.",
    messages: [{ role: "user" as const, content: "Hi.", timestamp: 1 }],
  };
  void recorder.wrap((() => undefined) as never)(model, context, {});
  const reply: AssistantMessage = {
    ...(assistant("Done.", 5) as AssistantMessage),
    provider: "vercel-ai-gateway",
    usage: {
      input: 10,
      output: 10,
      cacheRead: markTokens(),
      cacheWrite: 0,
      totalTokens: markTokens() + 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  await recorder.record(reply);
}

// Run the first warmup of the idle period, when the cache is about to
// expire. Return the History version before and after, and the warmup
// requests that it sent.
async function runWarmup(conversationId: string) {
  const app = testApp();
  const requests: unknown[] = [];
  mockTitleModel("", {
    cacheReadTokens: markTokens(),
    onRequest: (request) => requests.push(request),
  });
  const warmup = scheduledWarmup(app);
  const before =
    await app.stores.events.loadCurrentHistoryVersion(conversationId);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
    await runCacheWarmup(app, warmup);
  } finally {
    vi.useRealTimers();
  }
  const after =
    await app.stores.events.loadCurrentHistoryVersion(conversationId);
  return { before, after, requests };
}

// Backends that wait on the advisory lock `withConversationEventLock` takes,
// `pg_advisory_xact_lock(hashtext(name))`: one bigint key, low 32 bits in
// `objid`.
async function lockWaiters(lockName: string): Promise<number> {
  const [row] = await baseApp().sql.query<{ waiters: number }>(
    `SELECT count(*)::int AS waiters FROM pg_locks
     WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
       AND objid::bigint = (hashtext($1)::bigint & 4294967295)`,
    [lockName],
  );
  return row?.waiters ?? 0;
}

// Wait until one backend waits on `lockName`. Fails if `settled` turns true
// first, or after 5 seconds. The warmup fakes `Date`, so this reads
// `performance`.
async function waitForLockWaiter(lockName: string, settled: () => boolean) {
  const deadline = performance.now() + 5_000;
  while ((await lockWaiters(lockName)) !== 1) {
    if (settled()) {
      throw new Error(`The placement finished without waiting on ${lockName}`);
    }
    if (performance.now() > deadline) {
      throw new Error(`No backend waited on ${lockName} within 5 seconds`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const historyText = async (conversationId: string) =>
  JSON.stringify(
    (await loadConversationProjection(testApp(), { conversationId })).messages,
  );

// Main's idle check sees only main's Runs. A swap under a core Turn would
// rewrite the History that the Turn reads and commits against.
describe.skipIf(!hasJuniorPostgresTestDatabase())(
  "idle compaction beside core Turns",
  () => {
    it("swaps the summary in when no core Turn is open", async () => {
      const conversationId = await startHarness();
      await endIdleTurn(conversationId);

      const { before, after, requests } = await runWarmup(conversationId);

      expect(after).not.toBe(before);
      const text = await historyText(conversationId);
      expect(text).toContain(SUMMARY);
      expect(text).not.toContain(OVERSIZED_TEXT.slice(0, 100));
      expect(requests).toEqual([]);
    });

    it("keeps the History and warms while a queued core Turn is open", async () => {
      const conversationId = await startHarness();
      await endIdleTurn(conversationId);
      const { turnId } = await harness.send({ text: "And the checksum?" });
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "queued",
      });

      const { before, after, requests } = await runWarmup(conversationId);

      expect(after).toBe(before);
      expect(await historyText(conversationId)).toContain(
        OVERSIZED_TEXT.slice(0, 100),
      );
      expect(requests).toHaveLength(1);
    });

    it("keeps the History and warms while a core Turn runs", async () => {
      let warmed: Awaited<ReturnType<typeof runWarmup>> | undefined;
      let state: string | undefined;
      await startHarness([
        {
          name: "inspect",
          description: "Inspects the build.",
          parameters: { type: "object", properties: {} },
          replay: "never",
          execute: async () => {
            const [open] = await findOpenTurns(
              harness.engineCtx,
              harness.conversationId,
            );
            state = open?.state;
            await endIdleTurn(harness.conversationId);
            warmed = await runWarmup(harness.conversationId);
            return { content: [{ type: "text", text: "Build 7421 is ok." }] };
          },
        },
      ]);
      await setModelReplies([
        createAssistantMessage({
          type: "toolCalls",
          calls: [{ name: "inspect", arguments: {}, id: "call-1" }],
        }),
        createAssistantMessage({ type: "text", text: "It is ok." }),
      ]);

      await harness.send({ text: "And the checksum?" });
      await harness.runUntilIdle();

      expect(state).toBe("running");
      expect(warmed?.after).toBe(warmed?.before);
      expect(warmed?.requests).toHaveLength(1);
    });

    it("keeps the History and warms while a core Turn waits", async () => {
      const reason = "sign-in:github";
      const conversationId = await startHarness([waitTool(reason)]);
      await setModelReplies([signInCallReply()]);
      const { turnId } = await harness.send({ text: "Open my PRs." });
      await harness.runUntilIdle();
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "waiting",
      });
      await endIdleTurn(conversationId);

      const { before, after, requests } = await runWarmup(conversationId);

      expect(after).toBe(before);
      expect(await historyText(conversationId)).toContain(
        OVERSIZED_TEXT.slice(0, 100),
      );
      expect(requests).toHaveLength(1);
    });

    // Core places Turns under the Conversation lock that the swap writes
    // under, so a placement that starts at the write waits for it.
    it("opens no core Turn between the open-Turn check and the write", async () => {
      const conversationId = await startHarness();
      await endIdleTurn(conversationId);
      const events = baseApp().stores.events;
      const replaceHistory = events.replaceHistory.bind(events);
      let atWrite!: () => void;
      const reachedWrite = new Promise<void>((resolve) => {
        atWrite = resolve;
      });
      let resume!: () => void;
      const resumed = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let openAtWrite: number | undefined;
      vi.spyOn(events, "replaceHistory").mockImplementation(async (...args) => {
        atWrite();
        await resumed;
        openAtWrite = (
          await findOpenTurns({ executor: baseApp().sql }, conversationId)
        ).length;
        return replaceHistory(...args);
      });

      const warming = runWarmup(conversationId);
      await reachedWrite;
      const lockName = `junior_conversation:${conversationId}`;
      expect(await lockWaiters(lockName)).toBe(0);
      let placed = false;
      const placing = harness
        .send({ text: "And the checksum?" })
        .finally(() => {
          placed = true;
        });
      await waitForLockWaiter(lockName, () => placed);
      resume();
      await warming;
      const { turnId } = await placing;

      expect(openAtWrite).toBe(0);
      expect(await historyText(conversationId)).toContain(SUMMARY);
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "queued",
      });
    });
  },
);
