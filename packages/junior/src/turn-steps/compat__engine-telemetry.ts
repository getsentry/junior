// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Queries tell core's work from main's by
// `app.turn.engine`, and main's dashboards count stalled work by main's
// requeue events (chat/task-execution/heartbeat.ts:129, :151).
import type { EngineLogEvent } from "@/core/engine-context";
import type { SpanAttributes } from "@/core/telemetry";

const ENGINE = { "app.turn.engine": "core" } as const;

// Main's names for the sweep's finds: a lease that expired, and work that
// waited with no wake.
type MainRequeueEvent =
  | "conversation.work.lease_expired.requeued"
  | "conversation.work.pending.requeued";

const MAIN_REQUEUE_EVENTS = new Map<unknown, MainRequeueEvent>([
  ["lease_expired", "conversation.work.lease_expired.requeued"],
  ["queued_lost", "conversation.work.pending.requeued"],
  ["input_unplaced", "conversation.work.pending.requeued"],
]);

/** Compat: the engine attribute that core's `queue.process` spans carry. */
export function compat__engineSpanAttributes(name: string): SpanAttributes {
  return name === "queue.process" ? ENGINE : {};
}

/**
 * Compat: the log records that one of core's log events writes, with main's
 * engine attribute, and main's event for a requeue that the sweep found.
 */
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
