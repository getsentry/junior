// The host's part of a core model request's `gen_ai.chat` span. Core sends
// every request through AI Gateway, and the attributes keep the names of
// main's spans so existing queries keep working. A private Conversation
// records only message metadata, never content.
import { performance } from "node:perf_hooks";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  toCanonicalInputMessage,
  toCanonicalOutputMessage,
  toGenAiMessagesTraceAttributes,
} from "@/chat/conversation-privacy";
import {
  extractGenAiUsageAttributes,
  normalizeGenAiFinishReason,
  serializeGenAiAttribute,
} from "@/chat/logging";
import { gatewayRoutingAttributes } from "@/chat/pi/gateway-routing-attributes";
import { requestPrefixAttributes } from "@/chat/pi/request-prefix-attributes";
import type { ModelSpans } from "@/core/model/client";
import type { ModelFailure } from "@/core/model/failure";
import { noteStepModelReply, noteStepModelRequest } from "./step-agent-span";

const GATEWAY_ATTRIBUTES = {
  "gen_ai.provider.name": "vercel-ai-gateway",
  "server.address": "ai-gateway.vercel.sh",
  "server.port": 443,
} as const;

/**
 * The span attributes and diagnostics of core's AI Gateway requests. Each
 * request is the agent's own, such as a step, a context summary or a warmup,
 * so its span names the agent.
 */
export const gatewayModelSpans = (agentName: string): ModelSpans => ({
  request: ({ model, session, context }) => {
    const content = model.recordContent;
    // The step's agent span sums its requests.
    noteStepModelRequest(context);
    return {
      ...GATEWAY_ATTRIBUTES,
      "gen_ai.operation.name": "chat",
      "gen_ai.agent.name": agentName,
      "gen_ai.request.model": model.id,
      "gen_ai.request.stream": true,
      "gen_ai.output.type": "text",
      "gen_ai.conversation.id": session,
      ...(model.reasoning !== "none"
        ? { "gen_ai.request.reasoning.level": model.reasoning }
        : undefined),
      "app.conversation.privacy": content ? "public" : "private",
      ...toGenAiMessagesTraceAttributes("gen_ai.input", context.messages),
      ...(content
        ? {
            "gen_ai.input.messages": serializeGenAiAttribute(
              context.messages.map(toCanonicalInputMessage),
            ),
          }
        : undefined),
      ...(context.systemPrompt
        ? {
            "gen_ai.system_instructions.content_chars":
              context.systemPrompt.length,
            ...(content
              ? {
                  "gen_ai.system_instructions": serializeGenAiAttribute([
                    { type: "text", content: context.systemPrompt },
                  ]),
                }
              : undefined),
          }
        : undefined),
    };
  },
  reply: ({ model }, message) => {
    noteStepModelReply(message);
    return replyAttributes(model, message);
  },
  failure: (failure) => modelFailureAttributes(failure),
  // The cache prefix hashes of the request body, the Vercel request id and
  // event loop load when the response starts, and how AI Gateway routed the
  // request.
  hooks: (span) => {
    const eventLoopStart = performance.eventLoopUtilization();
    return {
      onPayload: (payload) => {
        span.setAttributes(requestPrefixAttributes(payload));
        return undefined;
      },
      onResponse: (response) => {
        const vercelId = response.headers["x-vercel-id"];
        if (vercelId) {
          span.setAttribute("app.ai.gateway.vercel_id", vercelId);
        }
        const { utilization } =
          performance.eventLoopUtilization(eventLoopStart);
        span.setAttribute(
          "app.ai.event_loop.utilization",
          Math.round(utilization * 1000) / 1000,
        );
      },
      onProviderStreamEvent: (event) => {
        const attributes = gatewayRoutingAttributes(event);
        if (attributes) {
          span.setAttributes(attributes);
        }
      },
    };
  },
});

function replyAttributes(
  model: { recordContent: boolean },
  message: AssistantMessage,
) {
  return {
    ...toGenAiMessagesTraceAttributes("gen_ai.output", [message]),
    ...(model.recordContent
      ? {
          "gen_ai.output.messages": serializeGenAiAttribute([
            toCanonicalOutputMessage(message),
          ]),
        }
      : undefined),
    ...extractGenAiUsageAttributes(message),
    // The 1h-retention part of the cache write. The key avoids "token",
    // because Sentry scrubs keys that contain it.
    "app.ai.usage.cache_write_1h": message.usage.cacheWrite1h,
    "gen_ai.response.finish_reasons": [
      normalizeGenAiFinishReason(message.stopReason),
    ],
    "gen_ai.response.model": message.model,
    "gen_ai.response.id": message.responseId,
  };
}

/** The span and log attributes of a failed model request, with main's names. */
export function modelFailureAttributes(
  failure: ModelFailure,
): Record<string, string | number | boolean> {
  return {
    "app.ai.provider_error.kind": failure.kind,
    "app.ai.provider_error.retryable": failure.retryable,
    "app.ai.provider_error.summary": failure.message,
    ...(failure.status !== undefined
      ? { "app.ai.provider_error.status": failure.status }
      : undefined),
    ...(failure.providerType
      ? { "app.ai.provider_error.type": failure.providerType }
      : undefined),
    ...(failure.retryAfterMs !== undefined
      ? { "app.ai.provider_error.retry_after_ms": failure.retryAfterMs }
      : undefined),
  };
}
