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

const NO_DSN = "https://public@example.com/1";

let testCalls: SpanJSON[] = [];
const callEndMs = new WeakMap<SpanJSON, number>();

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

function discardTransport(): ReturnType<typeof Sentry.makeNodeTransport> {
  return { send: async () => ({ statusCode: 200 }), flush: async () => true };
}

if (!Sentry.getClient()) {
  const client = Sentry.init({
    ...createSentryOptions({}),
    dsn: dsn ?? NO_DSN,
    environment: "evals",
    tracesSampleRate: 1,
    transport: dsn ? roachTransport : discardTransport,
    defaultIntegrations: false,
    integrations: aiIntegrations(),
  });
  if (!client) throw new Error("model-spans: Sentry.init made no client");
  client.on("spanStart", (span) => {
    const threadId = Sentry.getIsolationScope().getScopeData().conversationId;
    if (threadId && opOf(Sentry.spanToJSON(span))?.startsWith("gen_ai.")) {
      span.setAttribute(CONVERSATION_ATTRIBUTE, threadId);
    }
  });
  client.on("spanEnd", (span) => {
    const json = Sentry.spanToJSON(span);
    const op = opOf(json);
    if (
      testThreadId &&
      op &&
      MODEL_OPS.has(op) &&
      json.attributes?.["gen_ai.prompt.name"] !== JUDGE_PROMPT_NAME
    ) {
      callEndMs.set(json, performance.now());
      testCalls.push(json);
      if (json.status && json.status !== "ok") {
        console.warn(
          `[evals] Model call failed: ${JSON.stringify({ op, status: json.status, model: json.attributes["gen_ai.request.model"], error: json.attributes["error.type"], ms: Math.round(((json.end_timestamp ?? json.start_timestamp) - json.start_timestamp) * 1000) })}`,
        );
      }
    }
  });
}

let testThreadId: string | undefined;

export interface ModelCall {
  op: string;
  model: string;
  promptName: string | undefined;
  ms: number;
  endMs: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
}

export function testModelCalls(): ModelCall[] {
  const text = (span: SpanJSON, key: string) => {
    const value = span.attributes?.[key];
    return typeof value === "string" ? value : undefined;
  };
  return testCalls.map((span) => ({
    op: opOf(span)!,
    model: text(span, "gen_ai.request.model") ?? "unknown",
    promptName:
      text(span, "gen_ai.prompt.name") ?? text(span, "gen_ai.function_id"),
    ms:
      ((span.end_timestamp ?? span.start_timestamp) - span.start_timestamp) *
      1000,
    endMs: callEndMs.get(span)!,
    inputTokens: number(span, "gen_ai.usage.input_tokens"),
    cachedTokens: number(span, "gen_ai.usage.cache_read.input_tokens"),
    outputTokens: number(span, "gen_ai.usage.output_tokens"),
    costUsd: costUsd(span),
  }));
}

aroundEach(async (runTest) => {
  const threadId = randomUUID();
  testThreadId = threadId;
  testCalls = [];
  try {
    await Sentry.withIsolationScope(async (scope) => {
      scope.setConversationId(threadId);
      await runTest();
    });
  } finally {
    testThreadId = undefined;
  }
});

afterEach(async ({ task }) => {
  if (dsn) await Sentry.flush(10_000);
  const threadId = testThreadId;
  const run = task.meta.harness?.run;
  if (!threadId || !run || testCalls.length === 0) return;
  const usage = usageOf(testCalls);
  run.usage = {
    ...run.usage,
    ...usage,
    metadata: { ...run.usage.metadata, ...usage.metadata },
  };
  if (dsn) run.artifacts = { ...run.artifacts, threadId };
});
