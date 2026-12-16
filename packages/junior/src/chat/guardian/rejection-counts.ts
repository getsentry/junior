import type { ToolActionDecision } from "./proposal";

export interface ToolActionRejectionCounts {
  consecutive: number;
  turn: number;
}

export interface AttemptState {
  before: number;
  exhausted: boolean;
  rejected: boolean;
}

export function countReview(
  counts: ToolActionRejectionCounts,
  state: AttemptState,
  decision: ToolActionDecision,
): boolean {
  if (state.rejected) return false;
  if (decision === "allow") {
    counts.consecutive = 0;
    return false;
  }
  state.rejected = true;
  counts.consecutive = state.before + 1;
  if (decision === "deny") counts.turn += 1;
  return true;
}

export function countToolActionRejections(
  reviews: readonly { attemptId: string; decision: ToolActionDecision }[],
): ToolActionRejectionCounts {
  const counts = { consecutive: 0, turn: 0 };
  const attempts = new Map<string, AttemptState>();
  for (const { attemptId, decision } of reviews) {
    let state = attempts.get(attemptId);
    if (!state) {
      state = { before: counts.consecutive, exhausted: false, rejected: false };
      attempts.set(attemptId, state);
    }
    countReview(counts, state, decision);
  }
  return counts;
}
