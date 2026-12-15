import type { Source } from "@sentry/junior-plugin-api";
import {
  withSpan,
  type LogContext,
  type SetSpanAttributes,
} from "@/chat/logging";
import { continueTrace, getActiveSpan } from "@/chat/sentry";
import { measureTurnCompactionWait } from "@/chat/services/context-compaction-telemetry";
import type { InboundMessage, TraceContext } from "@/chat/task-execution/state";

export function turnTriggerLogContext(
  sourceKind: string | undefined,
  eventTypes: Iterable<string>,
): LogContext {
  const eventType = [...new Set(eventTypes)].sort().join(",");
  return {
    turnSourceKind: sourceKind,
    ...(eventType ? { eventType } : undefined),
  };
}

export function sourceTriggerLogContext(
  source: Source | undefined,
): LogContext {
  return turnTriggerLogContext(
    source?.kind,
    source?.kind === "event" ? [source.eventType] : [],
  );
}

export interface TurnInputTelemetry {
  count: number;
  oldestCreatedAtMs: number;
  oldestReceivedAtMs: number;
  traceContexts: TraceContext[];
}

export function turnInputTelemetry(
  messages: readonly InboundMessage[],
): TurnInputTelemetry | undefined {
  const oldest = messages[0];
  if (!oldest) return undefined;
  return {
    count: messages.length,
    oldestCreatedAtMs: oldest.createdAtMs,
    oldestReceivedAtMs: oldest.receivedAtMs,
    traceContexts: messages.flatMap((message) => message.traceContext ?? []),
  };
}

const SENTRY_TRACE_PATTERN = /^([0-9a-f]{32})-([0-9a-f]{16})(?:-([01]))?$/;

function spanLinks({ sentryTrace }: TraceContext) {
  const [, traceId, spanId, sampled] =
    SENTRY_TRACE_PATTERN.exec(sentryTrace) ?? [];
  return traceId && spanId
    ? [{ context: { traceId, spanId, traceFlags: sampled === "1" ? 1 : 0 } }]
    : [];
}

export async function withTurnSpan<T>(
  context: LogContext,
  input: Pick<TurnInputTelemetry, "traceContexts"> | undefined,
  callback: (setSpanAttributes: SetSpanAttributes) => Promise<T>,
): Promise<T> {
  const [parent, ...others] = input?.traceContexts ?? [];
  if (!parent) {
    return await withSpan("chat.turn", "chat.turn", context, (set) =>
      measureTurnCompactionWait(set, () => callback(set)),
    );
  }
  const activeSpan = getActiveSpan();
  const links = [
    ...others.flatMap(spanLinks),
    ...(activeSpan ? [{ context: activeSpan.spanContext() }] : []),
  ];
  const { baggage, sentryTrace } = parent;
  return await continueTrace({ baggage, sentryTrace }, () =>
    withSpan("chat.turn", "chat.turn", context, async (setSpanAttributes) => {
      getActiveSpan()?.addLinks(links);
      return await measureTurnCompactionWait(setSpanAttributes, () =>
        callback(setSpanAttributes),
      );
    }),
  );
}

export function getTurnInputSpanAttributes(
  input: TurnInputTelemetry,
  turnStartedAtMs: number,
): Record<string, number> {
  const attributes: Record<string, number> = {
    "app.turn.input_count": input.count,
  };
  const deliveryLagMs = input.oldestReceivedAtMs - input.oldestCreatedAtMs;
  if (deliveryLagMs >= 0) {
    attributes["app.turn.delivery_lag_ms"] = Math.round(deliveryLagMs);
  }
  const waitMs = turnStartedAtMs - input.oldestReceivedAtMs;
  if (waitMs >= 0) {
    attributes["app.turn.wait_ms"] = Math.round(waitMs);
  }
  return attributes;
}
