import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { resolveRootVisibility } from "@/threads/sql/privacy";

/**
 * The word-search vector of a Conversation's title and summary. It matches
 * the expression of `junior_conversations_search_idx`, so searches use it.
 */
export const threadSearchVector = sql`to_tsvector('english', coalesce(${juniorThreads.title}, '') || ' ' || coalesce(${juniorThreads.summary}, ''))`;

/** The stored Conversation metadata that a Turn may update. */
export type ThreadMetadata = {
  summary?: string;
  throughSeq?: number;
  title?: string;
};

/** Read the Conversation metadata of one Conversation. */
export async function readThreadMetadata(
  db: JuniorDatabase,
  conversationId: string,
): Promise<ThreadMetadata | undefined> {
  const [row] = await db
    .select({
      summary: juniorThreads.summary,
      throughSeq: juniorThreads.metadataThroughSeq,
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  if (!row) return undefined;
  return {
    ...(row.summary ? { summary: row.summary } : undefined),
    ...(row.throughSeq !== null ? { throughSeq: row.throughSeq } : undefined),
    ...(row.title ? { title: row.title } : undefined),
  };
}

/**
 * Store the summary that covers events through `throughSeq`. Returns false
 * when stored metadata already covers that event, so a retry or an older
 * Turn never replaces newer metadata.
 */
export async function writeThreadMetadata(
  db: JuniorDatabase,
  input: {
    conversationId: string;
    summary: string;
    throughSeq: number;
  },
): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const [conversation] = await tx
      .select({ transcriptPurgedAt: juniorThreads.transcriptPurgedAt })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, input.conversationId))
      .for("update");
    if (!conversation) {
      throw new Error(`Conversation ${input.conversationId} is unavailable`);
    }
    // Purge cleared the metadata of a private Conversation. A summary written
    // now would bring purged content back.
    if (conversation.transcriptPurgedAt) {
      const root = await resolveRootVisibility(
        { db: () => tx },
        input.conversationId,
      );
      if (root.visibility !== "public") {
        throw new Error(
          `Cannot store metadata for purged non-public Conversation ${input.conversationId}`,
        );
      }
    }
    const updated = await tx
      .update(juniorThreads)
      .set({
        detailVersion: nextDetailVersion,
        metadataThroughSeq: input.throughSeq,
        summary: input.summary,
      })
      .where(
        and(
          eq(juniorThreads.conversationId, input.conversationId),
          or(
            isNull(juniorThreads.metadataThroughSeq),
            lt(juniorThreads.metadataThroughSeq, input.throughSeq),
          ),
        ),
      )
      .returning({ conversationId: juniorThreads.conversationId });
    return updated.length > 0;
  });
}
