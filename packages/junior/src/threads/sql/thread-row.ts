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

/**
 * Establish the conversation metadata row on first contact for content writes
 * (conversation events, visible transcript) that can land before activity has
 * created the row, and whose tables FK to it.
 *
 * First contact creates the row; every later content write advances the
 * activity clock so retention mirrors append-refresh semantics (each content
 * append refreshes the retention window). Background observations may opt out
 * and leave an existing row unchanged. The timestamp is content-intrinsic (the
 * first item's `createdAtMs`), and `greatest(...)` guarantees a backfilled or
 * imported historical write — which carries an old timestamp — can never
 * regress `last_activity_at`.
 */
export async function ensureThreadRow(
  executor: JuniorSqlDatabase,
  conversationId: string,
  atMs: number,
  options: {
    activity?: "preserve";
    /** The write's events. Searchable ones raise the search watermark. */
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
      conversationId,
      createdAt: at,
      lastActivityAt: at,
      updatedAt: at,
      executionStatus: "idle",
      // A first-contact row has no parent, and a parent cannot be added later.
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

// TODO(dcramer): Read `kind` as stored after the NOT NULL contract, and drop
// the null fallback in both readers below.

/** Decode a stored kind. A null kind comes from a writer of an older deploy. */
export function threadKindFromRow(row: {
  kind: ThreadKind | null;
  parentConversationId: string | null;
}): ThreadKind {
  // Keep this fallback the same as `threadKindSql`.
  const kind = row.kind ?? (row.parentConversationId ? "task" : "thread");
  if (!THREAD_KINDS.has(kind)) {
    throw new Error("Conversation record kind is invalid");
  }
  return kind;
}

/** SQL for the kind of a row, with the same null fallback as `threadKindFromRow`. */
export function threadKindSql(conversation: {
  kind: AnyPgColumn;
  parentConversationId: AnyPgColumn;
}): SQL<ThreadKind> {
  return sql<ThreadKind>`coalesce(${conversation.kind}, case when ${conversation.parentConversationId} is null then 'thread' else 'task' end)`;
}
