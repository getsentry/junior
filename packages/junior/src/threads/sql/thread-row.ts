import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { JuniorSqlDatabase } from "@/db/db";
import type { ThreadKind } from "@/threads/store";
import { juniorThreads } from "@/db/schema";
import {
  lastSearchableSeq,
  searchWatermarkSet,
  type WrittenEvents,
} from "@/thread-events/search-watermark";
import { nextDetailVersion } from "./detail-version";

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
      conversationId: threadId,
      createdAt: at,
      lastActivityAt: at,
      updatedAt: at,
      executionStatus: "idle",
      kind: "thread",
      lastSearchableSeq: options.events && lastSearchableSeq(options.events),
    });
  if (options.activity === "preserve") {
    await (watermark
      ? insert.onConflictDoUpdate({
          target: juniorThreads.conversationId,
          set: watermark,
        })
      : insert.onConflictDoNothing({
          target: juniorThreads.conversationId,
        }));
    return;
  }
  await insert.onConflictDoUpdate({
    target: juniorThreads.conversationId,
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
export function threadKindFromRow(row: {
  kind: ThreadKind | null;
  parentConversationId: string | null;
}): ThreadKind {
  const kind = row.kind ?? (row.parentConversationId ? "task" : "thread");
  if (!THREAD_KINDS.has(kind)) {
    throw new Error("Conversation record kind is invalid");
  }
  return kind;
}

export function threadKindSql(thread: {
  kind: AnyPgColumn;
  parentConversationId: AnyPgColumn;
}): SQL<ThreadKind> {
  return sql<ThreadKind>`coalesce(${thread.kind}, case when ${thread.parentConversationId} is null then 'thread' else 'task' end)`;
}
