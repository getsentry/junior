import * as z from "zod";

/** Present the zero-based Message sequence as a one-based Request id. */
export function requestLabel(seq: number): string {
  return "R" + (seq + 1);
}

export const requestId = z.string().regex(/^R[1-9][0-9]*$/);
export const requestOutcomes = z.object({
  done: z.array(requestId),
  failed: z.array(requestId),
});
export type RequestOutcomes = z.infer<typeof requestOutcomes>;

export const reactionFields = {
  request: requestId,
  emoji: z.enum(["👍", "🙏", "❤️", "🎉"]),
};
// The stored reaction uses Slack's alias, like `addReaction`.
export const reactionAliases: Record<LeadReaction["emoji"], string> = {
  "👍": "+1",
  "🙏": "pray",
  "❤️": "heart",
  "🎉": "tada",
};
export const leadReaction = z.object(reactionFields);
export type LeadReaction = z.infer<typeof leadReaction>;

export type LeadOutcome = {
  requests?: RequestOutcomes | undefined;
  reactions: LeadReaction[];
};
