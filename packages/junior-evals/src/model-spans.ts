import { randomUUID } from "node:crypto";
import { afterEach, aroundEach } from "vitest";
import * as Sentry from "@/chat/sentry";
import { createSentryOptions } from "@/instrumentation";
import { aiIntegrations } from "../../junior/tests/fixtures/sentry";
import { JUDGE_PROMPT_NAME } from "./fixture/judge";

type SpanJSON = ReturnType<typeof Sentry.spanToJSON>;

const MODEL_OPS = new Set([
  "gen_ai.chat",
  "gen_ai.decide",
  "gen_ai.generate_content",
]);
const CONVERSATION_ATTRIBUTE = "gen_ai.conversation.id";
const dsn = process.env["SENTRY_DSN"]?.trim() || undefined;
const sends = Boolean(dsn || process.env["SENTRY_SPOTLIGHT"]?.trim());
const SETTLE_TIMEOUT_MS = 10_000;

const callsByThread = new Map<string, SpanJSON[]>();
const openSpans = new WeakMap<object, string>();
const openByThread = new Map<string, number>();
const settledByThread = new Map<string, () => void>();

function modelSpansSettled(threadId: string): Promise<void> {
  if (!openByThread.get(threadId)) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, SETTLE_TIMEOUT_MS);
    settledByThread.set(threadId, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function opOf(span: SpanJSON): string | undefined {
  const op = span.attributes?.["sentry.op"];
  return typeof op === "string" ? op : undefined;
}

function number(span: SpanJSON, key: string): number {
  const value = span.attributes?.[key];
  return typeof value === "number" ? value : 0;
}

function costUsd(span: SpanJSON): number {
  const value = span.attributes?.["app.cost.total_usd"];
  return typeof value === "number"
    ? value
    : number(span, "gen_ai.cost.total_tokens");
}

function usageOf(calls: SpanJSON[]) {
  const sum = (key: string) =>
    calls.reduce((total, span) => total + number(span, key), 0);
  const models = [
    ...new Set(
      calls.flatMap((span) => {
        const model = span.attributes?.["gen_ai.request.model"];
        return typeof model === "string" ? [model] : [];
      }),
    ),
  ].sort();
  const inputTokens = sum("gen_ai.usage.input_tokens");
  const outputTokens = sum("gen_ai.usage.output_tokens");
  return {
    provider: "vercel-ai-gateway",
    ...(models.length > 0 ? { model: models.join(", ") } : undefined),
    inputTokens,
    outputTokens,
    reasoningTokens: sum("gen_ai.usage.reasoning.output_tokens"),
    totalTokens: inputTokens + outputTokens,
    metadata: {
      costUsd: calls.reduce((total, span) => total + costUsd(span), 0),
      cachedInputTokens: sum("gen_ai.usage.cache_read.input_tokens"),
      cacheCreationTokens: sum("gen_ai.usage.cache_creation.input_tokens"),
      llmCalls: calls.length,
      llmDurationMs: calls.reduce(
        (total, span) =>
          total +
          ((span.end_timestamp ?? span.start_timestamp) -
            span.start_timestamp) *
            1000,
        0,
      ),
    },
  };
}

function roachTransport(
  options: Parameters<typeof Sentry.makeNodeTransport>[0],
): ReturnType<typeof Sentry.makeNodeTransport> {
  let proxy: string | undefined;
  let transport: ReturnType<typeof Sentry.makeNodeTransport> | undefined;
  return {
    send(envelope) {
      const current = process.env["HTTPS_PROXY"] || undefined;
      if (!transport || current !== proxy) {
        proxy = current;
        transport = Sentry.makeNodeTransport({
          ...options,
          proxy: current ?? false,
        });
      }
      return transport.send(envelope);
    },
    flush: (timeout) => transport?.flush(timeout) ?? Promise.resolve(true),
  };
}

if (!Sentry.getClient()) {
  const client = Sentry.init({
    ...createSentryOptions({}),
    dsn,
    environment: "evals",
    tracesSampleRate: 1,
    transport: roachTransport,
    defaultIntegrations: false,
    integrations: aiIntegrations(),
  });
  if (!client) throw new Error("model-spans: Sentry.init made no client");
  client.on("spanStart", (span) => {
    const threadId = Sentry.getIsolationScope().getScopeData().conversationId;
    const op = opOf(Sentry.spanToJSON(span));
    if (!threadId || !op?.startsWith("gen_ai.")) return;
    span.setAttribute(CONVERSATION_ATTRIBUTE, threadId);
    if (MODEL_OPS.has(op)) {
      openSpans.set(span, threadId);
      openByThread.set(threadId, (openByThread.get(threadId) ?? 0) + 1);
    }
  });
  client.on("spanEnd", (span) => {
    const openThreadId = openSpans.get(span);
    if (openThreadId) {
      openSpans.delete(span);
      const open = (openByThread.get(openThreadId) ?? 1) - 1;
      if (open > 0) {
        openByThread.set(openThreadId, open);
      } else {
        openByThread.delete(openThreadId);
        settledByThread.get(openThreadId)?.();
        settledByThread.delete(openThreadId);
      }
    }
    const json = Sentry.spanToJSON(span);
    const op = opOf(json);
    const calls = callsByThread.get(
      String(json.attributes?.[CONVERSATION_ATTRIBUTE]),
    );
    if (
      calls &&
      op &&
      MODEL_OPS.has(op) &&
      json.attributes?.["gen_ai.prompt.name"] !== JUDGE_PROMPT_NAME
    ) {
      calls.push(json);
    }
  });
}

let testThreadId: string | undefined;

aroundEach(async (runTest) => {
  const threadId = randomUUID();
  testThreadId = threadId;
  callsByThread.set(threadId, []);
  try {
    await Sentry.withIsolationScope(async (scope) => {
      scope.setConversationId(threadId);
      await runTest();
    });
  } finally {
    callsByThread.delete(threadId);
    openByThread.delete(threadId);
    settledByThread.delete(threadId);
  }
});

afterEach(async ({ task }) => {
  const threadId = testThreadId;
  if (threadId) await modelSpansSettled(threadId);
  if (sends) await Sentry.flush(10_000);
  const calls = threadId ? callsByThread.get(threadId) : [];
  const run = task.meta.harness?.run;
  if (!threadId || !run || !calls?.length) return;
  const usage = usageOf(calls);
  run.usage = {
    ...run.usage,
    ...usage,
    metadata: { ...run.usage.metadata, ...usage.metadata },
  };
  if (dsn) run.artifacts = { ...run.artifacts, threadId };
});
