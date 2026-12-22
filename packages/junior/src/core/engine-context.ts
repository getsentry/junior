import type { QueueProvider } from "@/queue/contract";
import type { EngineTracer } from "@/core/telemetry";
import type { ReportTurnEnded } from "@/core/turn/end-report";
import type { JuniorSqlDatabase } from "@/db/db";

export type EngineQueue = QueueProvider & {
  wakeTopic: string;
};

export function engineQueue(
  queue: QueueProvider,
  wakeTopic: string,
): EngineQueue {
  return {
    messagingSystem: queue.messagingSystem,
    wakeTopic,
    send: (topic, payload, options) => queue.send(topic, payload, options),
    createCallback: (consumer) => queue.createCallback(consumer),
  };
}

export type RecordTurnEnd = (
  ctx: { executor: JuniorSqlDatabase },
  turn: { threadId: string; turnId: string },
) => Promise<void>;

export type RecordTurnsChanged = (
  ctx: { executor: JuniorSqlDatabase },
  threadId: string,
  change?: { stepCommitted: true },
) => Promise<void>;

export type RecordInputsTaken = (
  ctx: { executor: JuniorSqlDatabase },
  taken: {
    threadId: string;
    messageIds: readonly string[];
    firstOfTurn: boolean;
    actorIdentityId: string | null;
  },
) => Promise<void>;

export type EngineLogEvent =
  | "agent.turn.refusal_fallback"
  | "turn.ended.queue_message.rejected"
  | "turn.lease_check.failed"
  | "turn.release.failed"
  | "turn.step.deadline_reached"
  | "turn.step.error_after_abort"
  | "turn.stop.reconcile.failed"
  | "turn.stop.wake.failed"
  | "turn.sweep.requeued"
  | "turn.wake.queue_message.rejected";

export interface EngineLogger {
  warn(event: EngineLogEvent, attributes?: Record<string, unknown>): void;
  exception(
    error: unknown,
    event: EngineLogEvent,
    attributes?: Record<string, unknown>,
  ): void;
}

export interface EngineContext {
  executor: JuniorSqlDatabase;
  queue: EngineQueue;
  log: EngineLogger;
  tracer: EngineTracer;
  owner: string;
  leaseMs: number;
  reportTurnEnded?: ReportTurnEnded;
  recordTurnEnd: RecordTurnEnd;
  recordTurnsChanged: RecordTurnsChanged;
  recordInputsTaken: RecordInputsTaken;
  queueSecret: string | undefined;
}
