import { staticToolDefinitions } from "@/app/tool-support/registry";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { createCacheWarmingRecorder } from "@/chat/cache-warming/recorder";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import { WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import { commitMessages, loadThreadProjection } from "@/threads/projection";
import { turnBehavior } from "@/threads/kind-behavior";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { PiMessage } from "@/core/model/pi-messages";
import { getAgentIdleCompactionMarkTokens } from "@/chat/pi/context-budget";
import type { ToolDefinition } from "@/core/tool";
import { findOpenTurns } from "@/core/turn/state";
import type { BackgroundCompactionMessage } from "@/chat/compaction/background-compaction-queue";
import { requestAfterTurnEnded } from "@/turn-steps/background-compaction";
import { installGateway } from "../fixtures/ai-gateway";
import {
  assistant as assistantMessage,
  commitTurn,
  distillingApp,
  EARLY_RESULT,
  longTurn,
  observe,
  optIn,
  person,
} from "../fixtures/distillation";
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
const testApp = (): QueuedApp => ({ ...baseApp(), queue: queue() });

const GAPS_KEY = "junior:cache_warming:gaps:user:1:none";
const model = resolveGatewayModel("anthropic/claude-opus-5.5");
const markTokens = () =>
  getAgentIdleCompactionMarkTokens(
    model.id,
    testApp().config.bot.contextWindowTokens,
  );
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
  return harness.threadId;
}

async function endIdleTurn(threadId: string) {
  const app = testApp();
  const { messages } = await loadThreadProjection(app, {
    threadId,
  });
  const committed = await commitMessages(app, {
    threadId,
    messages: [...messages, ...history],
  });
  await app.stores.events.append(threadId, [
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
  await recordIdle(threadId, app);
}

async function recordIdle(threadId: string, app: QueuedApp) {
  for (let i = 0; i < 20; i++) {
    await app.state.appendToList(GAPS_KEY, 30 * 60_000);
  }
  onTestFinished(() => app.state.delete(GAPS_KEY));
  const recorder = createCacheWarmingRecorder(
    app,
    threadId,
    {
      userActor: true,
      idleNeedsPendingWork: turnBehavior({
        kind: "thread",
        hasParent: false,
        personInput: true,
      }).idleNeedsPendingWork,
    },
    { platform: "local", list: staticToolDefinitions },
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

async function runWarmup(threadId: string, app = testApp()) {
  const requests: unknown[] = [];
  mockTitleModel("", {
    cacheReadTokens: markTokens(),
    onRequest: (request) => requests.push(request),
  });
  const warmup = scheduledWarmup(app);
  const before = await app.stores.events.loadCurrentHistoryVersion(threadId);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
    await runCacheWarmup(app, warmup);
  } finally {
    vi.useRealTimers();
  }
  const after = await app.stores.events.loadCurrentHistoryVersion(threadId);
  return { before, after, requests };
}

async function lockWaiters(lockName: string): Promise<number> {
  const [row] = await baseApp().sql.query<{ waiters: number }>(
    `SELECT count(*)::int AS waiters FROM pg_locks
     WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
       AND objid::bigint = (hashtext($1)::bigint & 4294967295)`,
    [lockName],
  );
  return row?.waiters ?? 0;
}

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

const historyText = async (threadId: string) =>
  JSON.stringify(
    (await loadThreadProjection(testApp(), { threadId })).messages,
  );

const OBSERVATION = "(10:00) 🔴 The deploy checksum of build 7421 is 9f3a.";

async function endLongThread(app: QueuedApp, threadId: string) {
  await commitTurn(app.sql, threadId, longTurn("Find build 7421."));
  const turnId = await commitTurn(app.sql, threadId, [
    person("Thanks.", Date.now() - 1_000),
    assistantMessage([{ type: "text", text: "Any time." }], Date.now(), {
      input: markTokens(),
      cacheRead: 0,
      cacheWrite: 0,
    }),
  ]);
  const summaryRequests: BackgroundCompactionMessage[] = [];
  const queue = {
    send: async (message: BackgroundCompactionMessage) =>
      void summaryRequests.push(message),
  };
  await requestAfterTurnEnded(
    { app, bot: app.config.bot, queue },
    { executor: app.sql },
    { threadId, turnId, outcome: "completed" },
  );
  return { queue, summaryRequests, turnId };
}

async function prepareSummary(
  app: QueuedApp,
  { threadId, historyVersion, markSeq }: BackgroundCompactionMessage,
) {
  await app.stores.events.append(threadId, [
    {
      createdAtMs: Date.now(),
      data: {
        type: "compaction_prepared",
        markSeq,
        historyVersion,
        modelId: model.id,
        outcome: "ready",
        summary: SUMMARY,
      },
    },
  ]);
}

describe.skipIf(!hasJuniorPostgresTestDatabase())(
  "idle compaction with context distillation",
  () => {
    const distilling = (): QueuedApp => ({
      ...distillingApp(testApp()),
      queue: queue(),
    });

    it("swaps the observations in and asks for no summary when the person opted in", async () => {
      const app = distilling();
      const threadId = await startHarness();
      await optIn(app.sql, threadId);
      const gateway = await installGateway();
      for (let index = 0; index < 20; index += 1) {
        gateway.replyObject("Extract NEW observations", {
          observations: OBSERVATION,
        });
      }

      const ended = await endLongThread(app, threadId);
      await observe(app, threadId, ended.turnId, ended.queue);
      await recordIdle(threadId, app);
      const { before, after, requests } = await runWarmup(threadId, app);

      expect(ended.summaryRequests).toEqual([]);
      expect(after).not.toBe(before);
      const text = await historyText(threadId);
      expect(text).toContain(OBSERVATION);
      expect(text).not.toContain(EARLY_RESULT);
      expect(requests).toEqual([]);
    });

    it("asks for the normal summary and swaps it in when the observer fails", async () => {
      const app = distilling();
      const threadId = await startHarness();
      await optIn(app.sql, threadId);
      const gateway = await installGateway();
      gateway.replyObject("Extract NEW observations", { observations: "" });

      const ended = await endLongThread(app, threadId);
      expect(ended.summaryRequests).toEqual([]);
      await expect(
        observe(app, threadId, ended.turnId, ended.queue),
      ).rejects.toThrow("invalid_response");
      expect(ended.summaryRequests).toHaveLength(1);
      await prepareSummary(app, ended.summaryRequests[0]!);
      await recordIdle(threadId, app);
      const { before, after } = await runWarmup(threadId, app);

      expect(after).not.toBe(before);
      const text = await historyText(threadId);
      expect(text).toContain(SUMMARY);
      expect(text).not.toContain(EARLY_RESULT);
    });

    it("asks for the normal summary when the Turn ends and the person did not opt in", async () => {
      const app = distilling();
      const threadId = await startHarness();
      await installGateway();

      const ended = await endLongThread(app, threadId);
      expect(ended.summaryRequests).toHaveLength(1);
      await observe(app, threadId, ended.turnId, ended.queue);
      expect(ended.summaryRequests).toHaveLength(1);
      await prepareSummary(app, ended.summaryRequests[0]!);
      await recordIdle(threadId, app);
      await runWarmup(threadId, app);

      expect(await historyText(threadId)).toContain(SUMMARY);
    });
  },
);

describe.skipIf(!hasJuniorPostgresTestDatabase())(
  "idle compaction beside core Turns",
  () => {
    it("swaps the summary in when no core Turn is open", async () => {
      const threadId = await startHarness();
      await endIdleTurn(threadId);

      const { before, after, requests } = await runWarmup(threadId);

      expect(after).not.toBe(before);
      const text = await historyText(threadId);
      expect(text).toContain(SUMMARY);
      expect(text).not.toContain(OVERSIZED_TEXT.slice(0, 100));
      expect(requests).toEqual([]);
    });

    it("keeps the History and warms while a queued core Turn is open", async () => {
      const threadId = await startHarness();
      await endIdleTurn(threadId);
      const { turnId } = await harness.send({ text: "And the checksum?" });
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "queued",
      });

      const { before, after, requests } = await runWarmup(threadId);

      expect(after).toBe(before);
      expect(await historyText(threadId)).toContain(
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
              harness.threadId,
            );
            state = open?.state;
            await endIdleTurn(harness.threadId);
            warmed = await runWarmup(harness.threadId);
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
      const threadId = await startHarness([waitTool(reason)]);
      await setModelReplies([signInCallReply()]);
      const { turnId } = await harness.send({ text: "Open my PRs." });
      await harness.runUntilIdle();
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "waiting",
      });
      await endIdleTurn(threadId);

      const { before, after, requests } = await runWarmup(threadId);

      expect(after).toBe(before);
      expect(await historyText(threadId)).toContain(
        OVERSIZED_TEXT.slice(0, 100),
      );
      expect(requests).toHaveLength(1);
    });

    it("opens no core Turn between the open-Turn check and the write", async () => {
      const threadId = await startHarness();
      await endIdleTurn(threadId);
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
          await findOpenTurns({ executor: baseApp().sql }, threadId)
        ).length;
        return replaceHistory(...args);
      });

      const warming = runWarmup(threadId);
      await reachedWrite;
      const lockName = `junior_conversation:${threadId}`;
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
      expect(await historyText(threadId)).toContain(SUMMARY);
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "queued",
      });
    });
  },
);
