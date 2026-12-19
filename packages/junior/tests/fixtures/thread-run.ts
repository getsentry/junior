import { eq, sql } from "drizzle-orm";
import type { StateAdapter } from "chat";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { replaceThreadMetrics } from "@/threads/metrics";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { createSqlStore } from "@/threads/sql/store";
import type { ThreadRunMetrics, ThreadStore } from "@/threads/store";

type ThreadActivity = Omit<
  Parameters<ThreadStore["recordActivity"]>[0],
  "activityAtMs" | "nowMs"
>;

export async function recordThreadRun(
  executor: JuniorSqlDatabase,
  state: StateAdapter,
  args: ThreadActivity & {
    actorIdentityId?: string | undefined;
    createdAtMs: number;
    lastActivityAtMs: number;
    metrics: ThreadRunMetrics | null;
    runId?: string;
    updatedAtMs: number;
  },
): Promise<void> {
  const {
    actorIdentityId,
    createdAtMs,
    lastActivityAtMs,
    metrics,
    runId,
    updatedAtMs,
    ...activity
  } = args;
  await createSqlStore(executor, state).recordActivity({
    ...activity,
    activityAtMs: lastActivityAtMs,
    nowMs: createdAtMs,
  });
  await executor
    .db()
    .update(juniorThreads)
    .set({
      createdAt: sql`least(${juniorThreads.createdAt}, ${new Date(createdAtMs)})`,
      updatedAt: sql`greatest(${juniorThreads.updatedAt}, ${new Date(updatedAtMs)})`,
      detailVersion: nextDetailVersion,
    })
    .where(eq(juniorThreads.threadId, args.threadId));
  if (!metrics) return;
  if (!runId) throw new Error("Thread Run metrics require a Run id");
  await replaceThreadMetrics(executor, {
    actorIdentityId,
    threadId: args.threadId,
    runId,
    occurredAtMs: createdAtMs,
    updatedAtMs,
    ...metrics,
  });
}
