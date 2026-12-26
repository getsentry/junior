import { and, asc, eq, lte, or, sql } from "drizzle-orm";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import { historyBaseFromRow } from "@/core/history/base";
import { HISTORY_BASE_TYPE } from "@/core/history/items";
import { juniorThreadEvents } from "@/db/schema";
import type { ThreadsContext } from "@/threads/context";

export const DISTILLATION_REGISTRATION_NAME = "distillation";
const SEGMENT_EVENT = "segment";
const SEGMENT_VERSION = 1;

const seqSchema = z.number().int().nonnegative();
const segmentSchema = z
  .object({
    firstSeq: seqSchema,
    lastSeq: seqSchema,
    observations: z.string().min(1),
    tokens: z.number().int().nonnegative(),
    generation: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative().optional(),
    replaces: z.array(seqSchema).optional(),
    summarySeq: seqSchema.optional(),
  })
  .strict();

export type NewSegment = z.output<typeof segmentSchema>;
export type Segment = NewSegment & { seq: number };

export async function loadSegments(
  app: Pick<BaseContext, "sql">,
  threadId: string,
  throughSeq?: number,
): Promise<Segment[]> {
  const { payload, seq, type } = juniorThreadEvents;
  const rows = await app.sql
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        throughSeq === undefined ? undefined : lte(seq, throughSeq),
        or(
          eq(type, HISTORY_BASE_TYPE),
          and(
            eq(type, "structured_event"),
            eq(sql`${payload}->>'namespace'`, DISTILLATION_REGISTRATION_NAME),
            eq(sql`${payload}->>'name'`, SEGMENT_EVENT),
          ),
        ),
      ),
    )
    .orderBy(asc(seq));
  const baseRow = rows.find((row) => row.type === HISTORY_BASE_TYPE);
  const base = baseRow && historyBaseFromRow(baseRow);
  return [
    ...(base
      ? await loadSegments(app, base.sourceThreadId, base.throughSeq)
      : []),
    ...rows
      .filter((row) => row !== baseRow)
      .map((row) => ({
        ...segmentSchema.parse(row.payload["content"]),
        seq: row.seq,
      })),
  ];
}

export function liveSegments(stored: readonly Segment[]): {
  current: Segment[];
  originals: Segment[];
} {
  const summary = stored
    .filter(({ summarySeq }) => summarySeq !== undefined)
    .at(-1);
  const afterSummary = stored.filter(
    ({ lastSeq, summarySeq }) =>
      summarySeq === undefined && lastSeq > (summary?.lastSeq ?? -1),
  );
  const originals = afterSummary.filter(({ generation }) => generation === 0);
  const merged = afterSummary
    .filter(
      ({ generation, seq }) => generation > 0 && seq > (summary?.seq ?? -1),
    )
    .at(-1);
  return {
    originals,
    current: [
      ...(summary ? [summary] : []),
      ...(merged ? [merged] : []),
      ...originals.filter(({ seq }) => !merged?.replaces?.includes(seq)),
    ].sort((left, right) => left.firstSeq - right.firstSeq),
  };
}

export async function storeSegment(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
  segment: NewSegment,
): Promise<void> {
  const { firstSeq, generation, lastSeq, summarySeq } = segment;
  await app.stores.events.append(
    threadId,
    [
      {
        createdAtMs: Date.now(),
        idempotencyKey: [
          DISTILLATION_REGISTRATION_NAME,
          SEGMENT_EVENT,
          summarySeq === undefined ? generation : `summary-${summarySeq}`,
          firstSeq,
          lastSeq,
        ].join(":"),
        data: {
          type: "structured_event",
          namespace: DISTILLATION_REGISTRATION_NAME,
          name: SEGMENT_EVENT,
          version: SEGMENT_VERSION,
          content: segmentSchema.parse(segment),
        },
      },
    ],
    { activity: "preserve" },
  );
}
