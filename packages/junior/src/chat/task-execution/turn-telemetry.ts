import { type LogContext } from "@/chat/logging";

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
