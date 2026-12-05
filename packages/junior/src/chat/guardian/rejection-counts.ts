// How the gate counts rejected attempts toward its limits. Core counts a
// Turn's recorded decisions the same way at the start of each step.
import type { ToolActionDecision } from "./proposal";

/** The rejection counts that the limits read. */
export interface ToolActionRejectionCounts {
  /** Rejected attempts since the last all-allowed attempt. */
  consecutive: number;
  /** Denied attempts. An ask does not count. */
  turn: number;
}

/** The gate's state of one attempt while its actions are reviewed. */
export interface AttemptState {
  before: number;
  exhausted: boolean;
  rejected: boolean;
}

/**
 * Count one reviewed action of an attempt. An attempt with a rejection adds
 * one to the count from before the attempt, also when it has allowed
 * actions or spans several batches. An allowed action resets the count.
 * Return whether this action rejected the attempt.
 */
export function countReview(
  counts: ToolActionRejectionCounts,
  state: AttemptState,
  decision: ToolActionDecision,
): boolean {
  if (state.rejected) return false;
  if (decision === "allow") {
    // A later action of the same attempt can still add one.
    counts.consecutive = 0;
    return false;
  }
  state.rejected = true;
  counts.consecutive = state.before + 1;
  if (decision === "deny") counts.turn += 1;
  return true;
}

/**
 * The rejection counts after reviewed actions, in review order, counted as
 * the gate counts them. Core restores a Turn's counts from its decisions.
 */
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
