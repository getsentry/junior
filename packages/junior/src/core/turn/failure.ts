import type { Message } from "@earendil-works/pi-ai";
import type { ModelFailure } from "@/core/model/failure";
import type { TurnFailure } from "@/core/turn/state";

/**
 * Thrown by host code that runs in a step, such as a tool hook, the tools
 * builder or the prompt layout, to end the Turn as failed now. Core stores
 * `failure` and does not run the step again. Any other error makes the queue
 * retry the step. An optional loader's errors never fail the step, so one
 * from an optional loader does nothing.
 */
export class TurnFailedError extends Error {
  readonly failure: TurnFailure;

  constructor(message: string, failure: TurnFailure) {
    super(message);
    this.name = "TurnFailedError";
    this.failure = failure;
  }
}

/**
 * The `failureReason` of a Turn whose last try the time limit of its
 * `advanceConversation` call cut off, so its step had no tries left.
 */
export const TIME_LIMIT_FAILURE_REASON = "time_limit";

/**
 * The `failureReason` of a Turn whose last try lost its worker: the claim
 * that found no tries left took the Turn from an expired lease.
 */
export const WORKER_LOST_FAILURE_REASON = "worker_lost";

/** A failure that core reports to the host, with the facts that core has. */
export type FailureReport =
  /** A step threw, and the queue runs it again. */
  | { kind: "step_error"; error: unknown; turnId: string; elapsedMs: number }
  /** The step failed on each of its `attempts`, so the Turn fails. */
  | {
      kind: "attempts_exhausted";
      conversationId: string;
      turnId: string;
      attempts: number;
    }
  /** Host code failed the Turn with a `TurnFailedError` with no reference. */
  | { kind: "host_failed"; error: TurnFailedError; turnId: string }
  /** A tool call threw. Its error result goes to the model. */
  | { kind: "tool_failed"; error: unknown; toolName: string; callId: string }
  /** A model request failed in a way that ends the Turn. */
  | {
      kind: "model_failed";
      error: Error;
      turnId: string;
      failure: ModelFailure;
      /** The Turn's messages, with the failed reply last. */
      messages: Message[];
    };

/**
 * Reports a failure to the host and returns an opaque reference, which core
 * stores as the Turn's `failure_event_id` when the failure ends the Turn.
 */
export type CaptureFailure = (report: FailureReport) => string | undefined;

/**
 * A step fact: the step's model request failed in a way that can work later,
 * and its try `attempt` queued the Turn again after a backoff.
 */
export type ModelRetry = {
  kind: "model_retrying";
  turnId: string;
  failure: ModelFailure;
  attempt: number;
};
