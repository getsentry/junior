import { staticToolDefinitions } from "@/app/tool-support/registry";
import { type AppContext } from "@/app/context";
import { vi } from "vitest";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import type { CacheWarmupMessage } from "@/chat/cache-warming/queue";
import { CACHE_WARMUP_QUEUE_TOPIC } from "@/chat/queue/topics";
import type { InProcessQueue } from "./in-process-queue";
import { createCacheWarmingRecorder } from "@/chat/cache-warming/recorder";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { IDLE_HORIZON_MS, WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import { turnBehavior } from "@/threads/kind-behavior";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { coreTurnInbox } from "@/turn-inputs/ingress";
import type { PromptMode } from "@/chat/system-prompt-rules";

export const MINUTE = 60_000;
export const threadId = "local:test:cache-warming-segments";
export const workThreadId = "local:test:cache-warming-segments-work";
export const childThreadId = `${workThreadId}:child`;
export const openWorkThreadId = "local:test:cache-warming-segments-open";
export const timerThreadId = "local:test:cache-warming-segments-timer";
export const parentThreadId = "local:test:cache-warming-segments-parent";
export const automationThreadId =
  "local:test:cache-warming-segments-automation";
export const model = resolveGatewayModel("anthropic/claude-opus-5.5");
export const context: Context = {
  systemPrompt: "Answer the person.",
  messages: [{ role: "user", content: "Hi.", timestamp: 1 }],
};
export const finalReply: AssistantMessage = {
  role: "assistant",
  content: [{ type: "text", text: "Done." }],
  api: "anthropic-messages",
  provider: "vercel-ai-gateway",
  model: model.id,
  usage: {
    input: 10,
    output: 10,
    cacheRead: 60_000,
    cacheWrite: 0,
    totalTokens: 60_020,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp: 1,
};

export const definitionsKey = {
  platform: "local" as const,
  list: staticToolDefinitions,
};

export function turnOf(userActor: boolean, mode: PromptMode = "conversation") {
  const kind =
    mode === "automation"
      ? "automation"
      : mode === "child_agent"
        ? "task"
        : "thread";
  return {
    userActor,
    idleNeedsPendingWork: turnBehavior({
      kind,
      hasParent: kind === "task",
      personInput: userActor,
    }).idleNeedsPendingWork,
    engine: "main" as const,
  };
}

export async function endTurn(
  app: AppContext,
  userActor: boolean,
  id = threadId,
  turnContext = context,
  mode: PromptMode = "conversation",
) {
  const recorder = createCacheWarmingRecorder(
    app,
    id,
    turnOf(userActor, mode),
    definitionsKey,
  );
  void recorder.wrap((() => undefined) as never)(model, turnContext, {});
  await recorder.record(finalReply);
}

export const toolCall = (name: string): AssistantMessage => ({
  ...finalReply,
  content: [{ type: "toolCall", id: name, name, arguments: {} }],
  stopReason: "toolUse",
});

export async function endTurnWithAnswerTool(
  app: AppContext,
  toolName: string,
  mode: PromptMode,
) {
  const recorder = createCacheWarmingRecorder(
    app,
    threadId,
    turnOf(false, mode),
    definitionsKey,
  );
  const stream = recorder.wrap((() => undefined) as never);
  void stream(model, context, {});
  await recorder.record(toolCall("systemTime"));
  recorder.toolsReturned();
  vi.advanceTimersByTime(MINUTE);
  void stream(model, context, {});
  await recorder.record(toolCall(toolName));
  recorder.answerToolEnded(toolName);
  await recorder.stop();
}

export async function startChildAgent(app: AppContext) {
  const parentDestination = {
    platform: "local",
    threadId: parentThreadId,
  } as const;
  await app.stores.threads.recordActivity({
    threadId: parentThreadId,
    destination: parentDestination,
    source: "internal",
  });
  await spawnChildAgent(
    app,
    {
      actor: { name: "parent-agent", platform: "system" },
      idempotencyKey: "cache-warming-child",
      input: "Summarize the durable task.",
      parentThreadId,
      parentToolCallId: "cache-warming-child",
      parentTurnId: "cache-warming-child",
      reasoningLevel: "medium",
    },
    { turnInbox: { ...coreTurnInbox(app), wake: async () => undefined } },
  );
}

export type QueuedApp = AppContext & { queue: InProcessQueue };

export interface SentCacheWarmup {
  message: CacheWarmupMessage;
  delayMs: number;
}

export function sentCacheWarmups(app: QueuedApp): SentCacheWarmup[] {
  return app.queue.pending(CACHE_WARMUP_QUEUE_TOPIC).map((queued) => {
    const {
      signature: _signature,
      signatureVersion: _signatureVersion,
      signedAtMs: _signedAtMs,
      ...message
    } = queued.payload as CacheWarmupMessage & {
      signature: string;
      signatureVersion: string;
      signedAtMs: number;
    };
    return {
      message: message as CacheWarmupMessage,
      delayMs: (queued.delaySeconds ?? 0) * 1000,
    };
  });
}

export function scheduledHorizon(app: QueuedApp): CacheWarmupMessage {
  const message = sentCacheWarmups(app)
    .map((sent) => sent.message)
    .reverse()
    .find((sent) => sent.kind === "horizon");
  if (!message) throw new Error("No horizon message was scheduled.");
  return message;
}

type WarmupMessage = Extract<CacheWarmupMessage, { kind: "warmup" }>;

export function scheduledWarmup(app: QueuedApp): WarmupMessage {
  const message = sentCacheWarmups(app)
    .map((sent) => sent.message)
    .reverse()
    .find((sent): sent is WarmupMessage => sent.kind === "warmup");
  if (!message) throw new Error("No warmup was scheduled.");
  return message;
}

export const segmentGaps = (app: AppContext, segment: string) =>
  app.state.getList<number>(`junior:cache_warming:gaps:${segment}`);

export async function runIdleWarmups(
  app: QueuedApp,
  sinceMs: number,
): Promise<number[]> {
  const refreshedAtIdleMs: number[] = [];
  let horizonRan = false;
  for (let warmup = scheduledWarmup(app); ;) {
    vi.setSystemTime(warmup.cacheExpiresAtMs - WARMUP_MARGIN_MS);
    if (!horizonRan && Date.now() - sinceMs >= IDLE_HORIZON_MS) {
      await runCacheWarmup(app, scheduledHorizon(app));
      horizonRan = true;
    }
    await runCacheWarmup(app, warmup);
    const next = scheduledWarmup(app);
    if (next.generation === warmup.generation && next.cycle === warmup.cycle) {
      return refreshedAtIdleMs;
    }
    refreshedAtIdleMs.push(Date.now() - sinceMs);
    warmup = next;
  }
}
