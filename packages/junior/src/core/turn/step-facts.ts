import { and, asc, eq } from "drizzle-orm";
import * as z from "zod";
import type { EngineContext } from "@/core/engine-context";
import { STEP_FACT_EVENT_TYPE } from "@/core/history/host-event-types";
import type { HostEvent } from "@/core/history/write";
import { juniorThreadEvents } from "@/db/schema/thread-events";

const stepFactSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("continuation"),
    reason: z.string(),
    answers: z.string(),
  }),
  z.object({ kind: z.literal("refusal_fallback"), modelId: z.string() }),
  z.object({ kind: z.literal("failed_reply"), text: z.string().min(1) }),
  z.object({ kind: z.literal("failed_reply_error"), text: z.string().min(1) }),
]);

export type StepFact = z.output<typeof stepFactSchema>;

export async function loadTurnStepFacts(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<StepFact[]> {
  const rows = await executor
    .db()
    .select({ payload: juniorThreadEvents.payload })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.turnId, turnId),
        eq(juniorThreadEvents.type, STEP_FACT_EVENT_TYPE),
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq));
  return rows.map((row) => stepFactSchema.parse(row.payload));
}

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
