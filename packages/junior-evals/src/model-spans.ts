/**
 * Gives each eval case the usage of its model calls, from Junior's model
 * spans. Each test is one Sentry conversation, so its background work counts
 * and other tests do not. `evals/github-actions.md` describes the report and
 * `SENTRY_DSN`.
 */
import { randomUUID } from "node:crypto";
import { afterEach, aroundEach } from "vitest";
import * as Sentry from "@/chat/sentry";
import { createSentryOptions } from "@/instrumentation";
import { aiIntegrations } from "../../junior/tests/fixtures/sentry";
import { JUDGE_PROMPT_NAME } from "./fixture/judge";

type SpanJSON = ReturnType<typeof Sentry.spanToJSON>;

// AI SDK calls that are not decisions record a `gen_ai.generate_content` span
// for each model request.
const MODEL_OPS = new Set([
  "gen_ai.chat",
  "gen_ai.decide",
  "gen_ai.generate_content",
]);
const CONVERSATION_ATTRIBUTE = "gen_ai.conversation.id";
const dsn = process.env["SENTRY_DSN"]?.trim() || undefined;
// `sentry local run` sets it. The SDK then also sends to that receiver.
const sends = Boolean(dsn || process.env["SENTRY_SPOTLIGHT"]?.trim());

const callsByConversation = new Map<string, SpanJSON[]>();

function opOf(span: SpanJSON): string | undefined {
  const op = span.attributes?.["sentry.op"];
  return typeof op === "string" ? op : undefined;
}

function number(span: SpanJSON, key: string): number {
  const value = span.attributes?.[key];
  return typeof value === "number" ? value : 0;
}

// AI SDK spans have the AI Gateway cost in USD under the SDK's key.
function costUsd(span: SpanJSON): number {
  const value = span.attributes?.["app.cost.total_usd"];
  return typeof value === "number"
    ? value
    : number(span, "gen_ai.cost.total_tokens");
}

/** Sum the model calls of one test in the vitest-evals usage shape. */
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

/**
 * Sends through the Roach proxy of the current test. The CI network jail
 * blocks direct requests, and the SDK reads the proxy only when it makes a
 * transport, so this makes one for each proxy.
 */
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

// Files that share a worker share its client.
if (!Sentry.getClient()) {
  const client = Sentry.init({
    ...createSentryOptions({}),
    dsn,
    environment: "evals",
    tracesSampleRate: 1,
    transport: roachTransport,
    // Default integrations patch Node and fetch for the whole worker. The
    // AI integrations record the model spans that this file reads.
    defaultIntegrations: false,
    integrations: aiIntegrations(),
  });
  if (!client) throw new Error("model-spans: Sentry.init made no client");
  // As the SDK's ConversationId integration does, which needs the defaults.
  client.on("spanStart", (span) => {
    const conversationId =
      Sentry.getIsolationScope().getScopeData().conversationId;
    if (
      conversationId &&
      opOf(Sentry.spanToJSON(span))?.startsWith("gen_ai.")
    ) {
      span.setAttribute(CONVERSATION_ATTRIBUTE, conversationId);
    }
  });
  client.on("spanEnd", (span) => {
    const json = Sentry.spanToJSON(span);
    const op = opOf(json);
    const calls = callsByConversation.get(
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

// Tests of one worker run one at a time.
let testConversationId: string | undefined;

aroundEach(async (runTest) => {
  const conversationId = randomUUID();
  testConversationId = conversationId;
  callsByConversation.set(conversationId, []);
  try {
    await Sentry.withIsolationScope(async (scope) => {
      scope.setConversationId(conversationId);
      await runTest();
    });
  } finally {
    callsByConversation.delete(conversationId);
  }
});

afterEach(async ({ task }) => {
  // Before Roach ends the session of the test and its proxy.
  if (sends) await Sentry.flush(10_000);
  const conversationId = testConversationId;
  const calls = conversationId ? callsByConversation.get(conversationId) : [];
  const run = task.meta.harness?.run;
  if (!conversationId || !run || !calls?.length) return;
  const usage = usageOf(calls);
  run.usage = {
    ...run.usage,
    ...usage,
    metadata: { ...run.usage.metadata, ...usage.metadata },
  };
  if (dsn) run.artifacts = { ...run.artifacts, conversationId };
});
