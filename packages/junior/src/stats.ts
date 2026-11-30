import { and, asc, gte, lte, sql } from "drizzle-orm";
import { getDb } from "@/chat/db";
import type { JuniorDatabase } from "@/db/db";
import { juniorStats } from "@/db/schema";

export interface Stat {
  count: number;
  date: string;
  metric: string;
  name: string;
  namespace: string;
}

export interface StatKey {
  metric: string;
  name: string;
  namespace: string;
}

function utcDate(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

// TODO: accept hour keys when junior_stats can store them for 24h workspace usage.
/** Increment one daily named counter. */
export async function incrementStat(
  key: StatKey,
  options: { nowMs?: number } = {},
): Promise<void> {
  await addStats([{ ...key, count: 1 }], options);
}

/**
 * Add amounts to daily named counters in one statement. An amount without a
 * `date` adds to the day of `nowMs`. Zero amounts add no row.
 */
export async function addStats(
  amounts: Array<StatKey & { count: number; date?: string }>,
  options: { nowMs?: number } = {},
): Promise<void> {
  await insertStats(getDb(), amounts, options);
}

async function insertStats(
  db: JuniorDatabase,
  amounts: Array<StatKey & { count: number; date?: string }>,
  options: { nowMs?: number } = {},
): Promise<void> {
  const date = utcDate(options.nowMs ?? Date.now());
  const values = amounts
    .filter((amount) => amount.count !== 0)
    .map((amount) => ({ ...amount, date: amount.date ?? date }));
  if (!values.length) return;
  await db
    .insert(juniorStats)
    .values(values)
    .onConflictDoUpdate({
      target: [
        juniorStats.date,
        juniorStats.namespace,
        juniorStats.metric,
        juniorStats.name,
      ],
      set: {
        count: sql`${juniorStats.count} + excluded.${sql.identifier(juniorStats.count.name)}`,
      },
    });
}

/** Read daily counters inside an inclusive UTC date range. */
export async function readStats(start: string, end: string): Promise<Stat[]> {
  return await getDb()
    .select({
      count: juniorStats.count,
      date: juniorStats.date,
      metric: juniorStats.metric,
      name: juniorStats.name,
      namespace: juniorStats.namespace,
    })
    .from(juniorStats)
    .where(and(gte(juniorStats.date, start), lte(juniorStats.date, end)))
    .orderBy(
      asc(juniorStats.date),
      asc(juniorStats.namespace),
      asc(juniorStats.metric),
      asc(juniorStats.name),
    );
}
