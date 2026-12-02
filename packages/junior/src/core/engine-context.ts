// The edges of the Turn engine that the host chooses. The host builds one
// context and passes it in, so core reads no process globals.
import type { QueueProvider } from "@/chat/queue/provider";
import type { EngineTracer } from "@/core/telemetry";
import type { ReportTurnEnded } from "@/core/turn/end-report";
import type { JuniorSqlDatabase } from "@/db/db";

/** The log events that core records. TELEMETRY.md names them. */
export type EngineLogEvent =
  | "agent.turn.provider.retrying"
  | "turn.ended.queue_message.rejected"
  | "turn.lease_check.failed"
  | "turn.release.failed"
  | "turn.step.deadline_reached"
  | "turn.step.error_after_abort"
  | "turn.stop.reconcile.failed"
  | "turn.stop.wake.failed"
  | "turn.sweep.requeued"
  | "turn.wake.queue_message.rejected";

/** Where core records its log events. The host writes them. */
export interface EngineLogger {
  warn(event: EngineLogEvent, attributes?: Record<string, unknown>): void;
  exception(
    error: unknown,
    event: EngineLogEvent,
    attributes?: Record<string, unknown>,
  ): void;
}

/**
 * What the host gives core: database, queue, logger, tracer, and config
 * values.
 */
export interface EngineContext {
  executor: JuniorSqlDatabase;
  queue: QueueProvider;
  log: EngineLogger;
  tracer: EngineTracer;
  /** Names the invocation that holds a Turn's lease. */
  owner: string;
  /** How long a claim holds a Turn's lease. */
  leaseMs: number;
  /** Receives the end of each Turn once, after the commit that ended it. */
  reportTurnEnded?: ReportTurnEnded;
  /** Signs and checks queue messages. Unset means they cannot be signed. */
  queueSecret: string | undefined;
}
