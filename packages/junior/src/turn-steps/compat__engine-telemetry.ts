import type { EngineLogEvent } from "@/core/engine-context";
import type { SpanAttributes } from "@/core/telemetry";

const ENGINE = { "app.turn.engine": "core" } as const;

type MainRequeueEvent =
  | "conversation.work.lease_expired.requeued"
  | "conversation.work.pending.requeued";

const MAIN_REQUEUE_EVENTS = new Map<unknown, MainRequeueEvent>([
  ["lease_expired", "conversation.work.lease_expired.requeued"],
  ["queued_lost", "conversation.work.pending.requeued"],
  ["input_unplaced", "conversation.work.pending.requeued"],
]);

export function compat__engineSpanAttributes(name: string): SpanAttributes {
  return name === "queue.process" ? ENGINE : {};
}

export function compat__engineLogRecords(
  event: EngineLogEvent,
  attributes: Record<string, unknown> | undefined,
): Array<{
  event: EngineLogEvent | MainRequeueEvent;
  attributes: Record<string, unknown> | undefined;
}> {
  if (event !== "turn.sweep.requeued" || !attributes) {
    return [{ event, attributes }];
  }
  const mainEvent = MAIN_REQUEUE_EVENTS.get(
    attributes["app.turn.sweep.reason"],
  );
  return [
    { event, attributes: { ...attributes, ...ENGINE } },
    ...(mainEvent
      ? [
          {
            event: mainEvent,
            attributes: {
              "app.turn.id": attributes["app.turn.id"],
              "gen_ai.conversation.id": attributes["gen_ai.conversation.id"],
              ...ENGINE,
            },
          },
        ]
      : []),
  ];
}
