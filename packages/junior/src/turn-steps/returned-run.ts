// Main's runtime returns a model run also when the run failed: it ends a
// model failure, the input limit and an action review that cannot run as
// a failed model run. It throws the execution limit, and core's other
// failures have no returned run on main.
import type { TurnRecord } from "@/core/turn/state";

/**
 * Whether main would have returned a model run for this core Turn, so its
 * code after a returned run, such as the completed reaction and the
 * automated-Turn count, applies.
 */
export function endedWithModelRun(turn: {
  state: TurnRecord["state"];
  failureCode: TurnRecord["failureCode"] | undefined;
  failureReason: TurnRecord["failureReason"] | undefined;
}): boolean {
  return (
    turn.state === "completed" ||
    (turn.state === "failed" &&
      (turn.failureCode === "model_failed" ||
        turn.failureReason === "action_review_unavailable"))
  );
}
