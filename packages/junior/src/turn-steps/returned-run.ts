import type { TurnRecord } from "@/core/turn/state";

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
