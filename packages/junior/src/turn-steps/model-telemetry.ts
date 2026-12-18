import { withChatRequestTelemetry } from "@/chat/pi/chat-span";
import type { ModelRequestTelemetry } from "@/core/model/client";
import type { ModelFailure } from "@/core/model/failure";

export const gatewayModelTelemetry =
  (agentName: string): ModelRequestTelemetry =>
  (request, failureOf, send) =>
    withChatRequestTelemetry(
      {
        attributes: {
          "gen_ai.agent.name": agentName,
          ...(request.model.reasoning !== "none"
            ? { "gen_ai.request.reasoning.level": request.model.reasoning }
            : undefined),
          ...request.spanAttributes,
        },
        endAttributes: (message) => {
          const failure = failureOf(message);
          return failure
            ? { ...modelFailureAttributes(failure), "error.type": failure.kind }
            : undefined;
        },
        ...(request.model.recordContent
          ? undefined
          : { messageAttributeMode: "metadata" as const }),
      },
      send,
    );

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
