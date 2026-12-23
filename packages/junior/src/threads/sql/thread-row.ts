import { eq, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { JuniorSqlDatabase } from "@/db/db";
import type { ThreadKind } from "@/records/thread-values";
import { juniorThreads } from "@/db/schema";
import {
  lastSearchableSeq,
  searchWatermarkSet,
  type WrittenEvents,
} from "@/thread-events/search-watermark";
import { nextDetailVersion } from "@/db/thread-detail-version";

export async function ensureThreadRow(
  executor: JuniorSqlDatabase,
  threadId: string,
  atMs: number,
  options: {
    activity?: "preserve";
    events?: WrittenEvents;
  } = {},
): Promise<void> {
  const at = new Date(atMs);
  const watermark = options.events && searchWatermarkSet(options.events);
  // oxlint-disable-next-line junior/touch-conversation-detail -- With `preserve`, only the search watermark changes, and the detail report does not show it.
  const insert = executor
    .db()
    .insert(juniorThreads)
    .values({
      threadId: threadId,
      createdAt: at,
      lastActivityAt: at,
      updatedAt: at,
      kind: "thread",
      lastSearchableSeq: options.events && lastSearchableSeq(options.events),
    });
  if (options.activity === "preserve") {
    await (watermark
      ? insert.onConflictDoUpdate({
          target: juniorThreads.threadId,
          set: watermark,
        })
      : insert.onConflictDoNothing({
          target: juniorThreads.threadId,
        }));
    return;
  }
  await insert.onConflictDoUpdate({
    target: juniorThreads.threadId,
    set: {
      lastActivityAt: sql`greatest(${juniorThreads.lastActivityAt}, excluded.last_activity_at)`,
      updatedAt: sql`greatest(${juniorThreads.updatedAt}, excluded.updated_at)`,
      transcriptPurgedAt: null,
      detailVersion: nextDetailVersion,
      ...watermark,
    },
  });
}

const THREAD_KINDS: ReadonlySet<string> = new Set<ThreadKind>([
  "thread",
  "automation",
  "lead",
  "task",
  "quick_question",
]);

/*
 * TODO(dcramer): Read `kind` as stored after the NOT NULL contract, and drop
 * the null fallback in both readers below.
 */
export function threadKindOf(
  kind: ThreadKind | null,
  parentThreadId: string | null | undefined,
): ThreadKind {
  const resolved = kind ?? (parentThreadId ? "task" : "thread");
  if (!THREAD_KINDS.has(resolved)) {
    throw new Error("Thread record kind is invalid");
  }
  return resolved;
}

export function threadKindSql(thread: {
  kind: AnyPgColumn;
  parentThreadId: AnyPgColumn;
}): SQL<ThreadKind> {
  return sql<ThreadKind>`coalesce(${thread.kind}, case when ${thread.parentThreadId} is null then 'thread' else 'task' end)`;
}

export async function touchThreadActivity(
  executor: JuniorSqlDatabase,
  threadId: string,
  at: Date,
): Promise<void> {
  await executor
    .db()
    .update(juniorThreads)
    .set({
      lastActivityAt: sql`greatest(${juniorThreads.lastActivityAt}, ${at.toISOString()}::timestamptz)`,
      detailVersion: nextDetailVersion,
    })
    .where(eq(juniorThreads.threadId, threadId));
}
