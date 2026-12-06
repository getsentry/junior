// The edges of the Turn engine that the host chooses. The host builds one
// context and passes it in, so core reads no process globals.
import type { QueueProvider } from "@/chat/queue/provider";
import type { EngineTracer } from "@/core/telemetry";
import type { ReportTurnEnded } from "@/core/turn/end-report";
import type { JuniorSqlDatabase } from "@/db/db";

/** The queue that core sends to, with the topic of its wakes there. */
export type EngineQueue = QueueProvider & {
  /** The host names it, such as one per deployment. */
  wakeTopic: string;
};

/**
 * The queue with the topic of core's wakes. Each call reads `queue`'s method
 * when it runs, as a call through `queue` itself does.
 */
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

/** Records the host's facts of an ending Turn, in the commit that ends it. */
export type RecordTurnEnd = (
  ctx: { executor: JuniorSqlDatabase },
  turn: { conversationId: string; turnId: string },
) => Promise<void>;

/** The log events that core records. TELEMETRY.md names them. */
export type EngineLogEvent =
  | "agent.turn.provider.retrying"
  | "agent.turn.refusal_fallback"
  | "conversation.work.lease_expired.requeued"
  | "conversation.work.pending.requeued"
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
  queue: EngineQueue;
  log: EngineLogger;
  tracer: EngineTracer;
  /** Names the invocation that holds a Turn's lease. */
  owner: string;
  /** How long a claim holds a Turn's lease. */
  leaseMs: number;
  /** Receives the end of each Turn once, after the commit that ended it. */
  reportTurnEnded?: ReportTurnEnded;
  /**
   * Records the host's facts of a Turn that completed or failed. It runs
   * inside the transaction that ends the Turn, under its Conversation lock,
   * after the Turn's history and replies. It may write only to the ending
   * Conversation, and a throw fails that commit.
   */
  recordTurnEnd: RecordTurnEnd;
  /** Signs and checks queue messages. Unset means they cannot be signed. */
  queueSecret: string | undefined;
}
