import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import {
  getInitialSystemMessage,
  getSystemMessageText,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  Message,
  SimpleStreamOptions,
  StreamFunction,
} from "@earendil-works/pi-ai/compat";
import * as Sentry from "@/chat/sentry";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";
import { gatewayRoutingAttributes } from "@/chat/pi/gateway-routing-attributes";
import { requestPrefixAttributes } from "@/chat/pi/request-prefix-attributes";
import {
  getCurrentThreadPrivacy,
  toGenAiMessagesTraceAttributes,
} from "@/chat/thread-privacy";
import { hasCompactedThreadContext } from "@/chat/services/context-compaction-marker";
import {
  createAssistantProviderError,
  getProviderErrorAttributes,
} from "@/chat/services/provider-error";

type TraceAttributes = Record<
  string,
  string | number | boolean | string[] | undefined
>;
type PiAiOptions = NonNullable<Parameters<typeof Sentry.piAiIntegration>[0]>;
type PiAiSpanResult = Parameters<NonNullable<PiAiOptions["onSpanEnd"]>>[2];

interface ChatRequestTelemetry {
  attributes?: TraceAttributes;
  endAttributes?: (message: AssistantMessage) => TraceAttributes | undefined;
  messageAttributeMode?: "metadata";
}

const chatRequestStorage = new AsyncLocalStorage<ChatRequestTelemetry>();

const PI_AI_SPAN_ORIGIN = "auto.ai.pi_ai";

export function withChatRequestTelemetry<T>(
  telemetry: ChatRequestTelemetry,
  callback: () => T,
): T {
  return chatRequestStorage.run(telemetry, callback);
}

export function withChatStreamTelemetry(
  telemetry: ChatRequestTelemetry,
  base: AgentRequestStreamFn,
): AgentRequestStreamFn {
  return (model, context, options) =>
    withChatRequestTelemetry(telemetry, () => base(model, context, options));
}

export function shouldRecordChatContent(): boolean {
  return (
    getCurrentThreadPrivacy() === "public" &&
    chatRequestStorage.getStore()?.messageAttributeMode !== "metadata"
  );
}

function activePiAiChatSpan(): Sentry.Span | undefined {
  const span = Sentry.getActiveSpan();
  if (!span) {
    return undefined;
  }
  const { attributes } = Sentry.spanToJSON(span);
  return attributes["sentry.origin"] === PI_AI_SPAN_ORIGIN ? span : undefined;
}

function buildStartAttributes(messages: Message[]): TraceAttributes {
  const system = getInitialSystemMessage(messages);
  const transcript = system ? messages.slice(1) : messages;
  return {
    "gen_ai.conversation.compacted":
      hasCompactedThreadContext(transcript) || undefined,
    ...toGenAiMessagesTraceAttributes("gen_ai.input", transcript),
    "gen_ai.system_instructions.content_chars": system
      ? getSystemMessageText(system).length
      : undefined,
  };
}

function buildEndAttributes(message: AssistantMessage): TraceAttributes {
  const { input, cacheRead, cacheWrite, cacheWrite1h } = message.usage;
  const inputTokens = input + cacheRead + cacheWrite;
  const providerError =
    message.stopReason === "error"
      ? createAssistantProviderError(message)
      : undefined;
  return {
    ...toGenAiMessagesTraceAttributes("gen_ai.output", [message]),
    "app.ai.usage.cache_write_1h": cacheWrite1h,
    "app.cost.total_usd": message.usage.cost.total,
    "gen_ai.usage.cache_hit_ratio":
      inputTokens > 0 ? cacheRead / inputTokens : undefined,
    ...(providerError && {
      ...getProviderErrorAttributes(providerError),
      "error.type": providerError.kind,
    }),
  };
}

function traceRequestHooks(
  span: Sentry.Span,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions {
  const eventLoopStart = performance.eventLoopUtilization();
  return {
    ...options,
    onPayload: async (payload, model) => {
      const nextPayload = await options?.onPayload?.(payload, model);
      span.setAttributes(requestPrefixAttributes(nextPayload ?? payload));
      return nextPayload;
    },
    onResponse: async (response, model) => {
      const { utilization } = performance.eventLoopUtilization(eventLoopStart);
      span.setAttributes({
        "app.ai.gateway.vercel_id": response.headers["x-vercel-id"],
        "app.ai.event_loop.utilization": Math.round(utilization * 1000) / 1000,
      });
      await options?.onResponse?.(response, model);
    },
    onProviderStreamEvent: async (event, model) => {
      span.setAttributes(gatewayRoutingAttributes(event) ?? {});
      await options?.onProviderStreamEvent?.(event, model);
    },
  };
}

export function setChatSpanStartAttributes(span: Sentry.Span): void {
  span.setAttributes({
    "app.conversation.privacy": getCurrentThreadPrivacy() ?? "private",
    ...chatRequestStorage.getStore()?.attributes,
  });
}

function isAssistantMessage(
  message: PiAiSpanResult["response"],
): message is AssistantMessage {
  return message?.role === "assistant" && message.usage !== undefined;
}

export function setChatSpanEndAttributes(
  span: Sentry.Span,
  _call: unknown,
  { response }: PiAiSpanResult,
): void {
  if (!isAssistantMessage(response)) {
    return;
  }
  span.setAttributes(buildEndAttributes(response));
}

export function withChatSpanAttributes(
  base: StreamFunction<"anthropic-messages", SimpleStreamOptions>,
): StreamFunction<"anthropic-messages", SimpleStreamOptions> {
  return (model, context, options) => {
    const span = activePiAiChatSpan();
    if (!span) {
      return base(model, context, options);
    }
    const telemetry = chatRequestStorage.getStore();
    span.setAttributes(buildStartAttributes(context.messages));
    const stream = base(model, context, traceRequestHooks(span, options));
    const endAttributes = telemetry?.endAttributes;
    if (endAttributes) {
      void stream.result().then((message) => {
        span.setAttributes(endAttributes(message) ?? {});
      });
    }
    return stream;
  };
}
