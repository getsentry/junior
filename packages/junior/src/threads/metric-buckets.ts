import { and, asc, gte, lte, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadMetrics } from "@/db/schema";
import type { ThreadMetric } from "@/db/schema/thread-metrics";

export interface ThreadMetricBucket {
  date: string;
  metric: ThreadMetric;
  value: number;
}

/** Sum all Conversation metrics into UTC hour buckets. */
export async function readThreadMetricBuckets(
  db: JuniorDatabase,
  options: { start: Date; end: Date },
): Promise<ThreadMetricBucket[]> {
  const date = sql<string>`to_char(${juniorThreadMetrics.occurredAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24')`;
  return await db
    .select({
      date,
      metric: juniorThreadMetrics.metric,
      value: sql<number>`sum(${juniorThreadMetrics.value})::double precision`,
    })
    .from(juniorThreadMetrics)
    .where(
      and(
        gte(juniorThreadMetrics.occurredAt, options.start),
        lte(juniorThreadMetrics.occurredAt, options.end),
      ),
    )
    .groupBy(date, juniorThreadMetrics.metric)
    .orderBy(asc(date), asc(juniorThreadMetrics.metric));
}
