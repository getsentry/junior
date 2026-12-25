import type { CandidateQuestion } from "./models";
import type { WrittenSegment } from "./segments";

export const SEGMENT_QUESTION: CandidateQuestion = {
  instructions:
    "The state is the latest user instructions of a Thread, oldest first. `candidate` is a note about earlier work in that Thread. Does an agent that acts on the last instruction need the facts in `candidate`?",
  criteria: {
    true: "The note has facts, decisions, or open work for the last instruction.",
    false: "The note is about something else.",
  },
};

export function keptWithin(
  segments: readonly WrittenSegment[],
  scores: readonly number[],
  tokens: number,
): Set<number> {
  const ranked = segments
    .map((_, index) => index)
    .sort((left, right) => scores[right]! - scores[left]!);
  const kept = new Set<number>();
  let used = 0;
  for (const index of ranked) {
    used += segments[index]!.tokens;
    if (used > tokens) break;
    kept.add(index);
  }
  return kept;
}
