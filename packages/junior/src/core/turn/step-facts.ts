// The facts that a Turn's steps commit about the Turn itself, such as a
// continuation that answered an ask, so later steps and tries read them from
// history instead of from memory. Main keeps the same facts as flags of one
// run (chat/agent/index.ts:1586-1590). Core has no runs, so a fact lasts for
// the Turn.
import { and, asc, eq } from "drizzle-orm";
import * as z from "zod";
import type { EngineContext } from "@/core/engine-context";
import type { HostEvent } from "@/core/history/write";
import { juniorConversationEvents } from "@/db/schema/conversation-events";

/** The event type of a step fact, which only core reads. */
export const STEP_FACT_EVENT_TYPE = "turn_step_fact";

const stepFactSchema = z.discriminatedUnion("kind", [
  // One more step that answers `answers`, a key that the host picks, such as
  // the ask that action review made.
  z.object({
    kind: z.literal("continuation"),
    reason: z.string(),
    answers: z.string(),
  }),
  // Later requests of the Turn go to `modelId` after a refusal.
  z.object({ kind: z.literal("refusal_fallback"), modelId: z.string() }),
  // The visible text of the failed model reply that ended the Turn, which
  // the host can show, as main shows a reply cut off by a provider error.
  z.object({ kind: z.literal("failed_reply"), text: z.string().min(1) }),
  // The error text of the failed model reply that ended the Turn, as the
  // provider sent it, which the host can pass on to the agent that asked.
  z.object({ kind: z.literal("failed_reply_error"), text: z.string().min(1) }),
]);

/** One fact that a step committed about its Turn. */
export type StepFact = z.output<typeof stepFactSchema>;

/** Reads the facts that the Turn's committed steps stored, in order. */
export async function loadTurnStepFacts(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<StepFact[]> {
  const rows = await executor
    .db()
    .select({ payload: juniorConversationEvents.payload })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.turnId, turnId),
        eq(juniorConversationEvents.type, STEP_FACT_EVENT_TYPE),
      ),
    )
    .orderBy(asc(juniorConversationEvents.seq));
  return rows.map((row) => stepFactSchema.parse(row.payload));
}

/** The events that store a step's facts, one per fact, keyed by the step. */
export function stepFactEvents(
  turn: { turnId: string; stepSeq: number },
  facts: readonly StepFact[],
): HostEvent[] {
  return facts.map((fact, index) => ({
    type: STEP_FACT_EVENT_TYPE,
    schemaVersion: 1,
    payload: fact,
    idempotencyKey: `step_fact:${turn.turnId}:${turn.stepSeq}:${index}`,
    createdAtMs: Date.now(),
  }));
}
