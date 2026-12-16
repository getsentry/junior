import type { Message } from "@earendil-works/pi-ai";
import type { ModelFailure } from "@/core/model/failure";
import type { TurnFailure } from "@/core/turn/state";

export class TurnFailedError extends Error {
  readonly failure: TurnFailure;

  constructor(message: string, failure: TurnFailure) {
    super(message);
    this.name = "TurnFailedError";
    this.failure = failure;
  }
}

export const TIME_LIMIT_FAILURE_REASON = "time_limit";

export const WORKER_LOST_FAILURE_REASON = "worker_lost";

export type FailureReport =
  | { kind: "step_error"; error: unknown; turnId: string; elapsedMs: number }
  | {
      kind: "attempts_exhausted";
      conversationId: string;
      turnId: string;
      attempts: number;
    }
  | { kind: "host_failed"; error: TurnFailedError; turnId: string }
  | { kind: "tool_failed"; error: unknown; toolName: string; callId: string }
  | {
      kind: "model_failed";
      error: Error;
      turnId: string;
      failure: ModelFailure;
      messages: Message[];
    };

export type CaptureFailure = (report: FailureReport) => string | undefined;

export type ModelRetry = {
  kind: "model_retrying";
  turnId: string;
  failure: ModelFailure;
  attempt: number;
};
