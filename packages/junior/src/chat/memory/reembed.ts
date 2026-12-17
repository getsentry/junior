import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  juniorMemoryEmbeddings,
  juniorMemoryMemories,
} from "@/db/schema/memory";
import { refreshEmbeddings } from "@/db/embeddings";
import {
  EMBEDDING_METRIC,
  hashEmbeddedContent,
  type MemoryEmbeddingProvider,
} from "./embedding";
import { MEMORY_EMBEDDING_DIMENSIONS } from "./types";
import { normalizeContent, type MemoryDb } from "./store";

async function listMissingVectors(args: {
  afterId: string | undefined;
  db: MemoryDb;
  embedder: MemoryEmbeddingProvider;
  limit: number;
  nowMs: number;
  timeoutMs: number;
}): Promise<Array<{ content: string; id: string }>> {
  const currentVector = args.db
    .select({ one: sql`1` })
    .from(juniorMemoryEmbeddings)
    .where(
      and(
        eq(juniorMemoryEmbeddings.memoryId, juniorMemoryMemories.id),
        eq(juniorMemoryEmbeddings.provider, args.embedder.provider),
        eq(juniorMemoryEmbeddings.model, args.embedder.model),
        eq(
          juniorMemoryEmbeddings.contentHash,
          juniorMemoryMemories.contentHash,
        ),
      ),
    );
  const missingIds = args.db
    .select({ id: juniorMemoryMemories.id })
    .from(juniorMemoryMemories)
    .where(
      and(
        isNull(juniorMemoryMemories.archivedAtMs),
        isNull(juniorMemoryMemories.supersededAtMs),
        isNull(juniorMemoryMemories.supersededById),
        or(
          isNull(juniorMemoryMemories.expiresAtMs),
          gt(juniorMemoryMemories.expiresAtMs, args.nowMs),
        ),
        args.afterId === undefined
          ? undefined
          : gt(juniorMemoryMemories.id, args.afterId),
        notExists(currentVector),
      ),
    )
    .orderBy(asc(juniorMemoryMemories.id))
    .limit(args.limit);
  return await args.db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('statement_timeout', ${String(args.timeoutMs)}, true)`,
    );
    return await tx
      .select({
        content: juniorMemoryMemories.content,
        id: juniorMemoryMemories.id,
      })
      .from(juniorMemoryMemories)
      .where(inArray(juniorMemoryMemories.id, missingIds))
      .orderBy(asc(juniorMemoryMemories.id));
  });
}

export async function reembedMemories(args: {
  batchSize: number;
  db: MemoryDb;
  deadlineMs: number;
  embedder: MemoryEmbeddingProvider;
  now?: () => number;
}): Promise<number> {
  const now = args.now ?? Date.now;
  const refresh = await refreshEmbeddings<{
    content: string;
    id: string;
    text: string;
  }>({
    batchSize: args.batchSize,
    deadlineMs: args.deadlineMs,
    dimensions: MEMORY_EMBEDDING_DIMENSIONS,
    embedder: args.embedder,
    now,
    listMissing: async ({ after, limit }) =>
      (
        await listMissingVectors({
          afterId: after?.id,
          db: args.db,
          embedder: args.embedder,
          limit,
          nowMs: now(),
          timeoutMs: Math.max(1, Math.ceil(args.deadlineMs - now())),
        })
      ).map((memory) => ({
        ...memory,
        text: normalizeContent(memory.content),
      })),
    write: async (rows, batch) => {
      const createdAtMs = now();
      await args.db
        .insert(juniorMemoryEmbeddings)
        .values(
          rows.map(({ item, vector }) => ({
            contentHash: hashEmbeddedContent(item.content),
            createdAtMs,
            dimensions: batch.dimensions,
            embedding: vector,
            memoryId: item.id,
            metric: EMBEDDING_METRIC,
            model: batch.model,
            provider: batch.provider,
          })),
        )
        .onConflictDoUpdate({
          target: [
            juniorMemoryEmbeddings.memoryId,
            juniorMemoryEmbeddings.provider,
            juniorMemoryEmbeddings.model,
          ],
          set: {
            contentHash: sql`excluded.content_hash`,
            createdAtMs: sql`excluded.created_at_ms`,
            dimensions: sql`excluded.dimensions`,
            embedding: sql`excluded.embedding`,
            metric: sql`excluded.metric`,
          },
        });
    },
  });
  return refresh.embedded;
}
