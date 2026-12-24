import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import {
  embedText,
  guardedCosineDistance,
  refreshEmbeddings,
  type EmbeddingBatch,
  type EmbeddingVector,
} from "@/db/embeddings";
import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEmbeddings, juniorThreads } from "@/db/schema";
import { mapBounded } from "@/fan-out";
import { embedTexts, type ThreadModelCost } from "@/chat/core-model";
import type { ThreadMetadata } from "@/threads/metadata/store";
import { GEN_AI_PROVIDER_NAME } from "@/chat/pi/client";

const MAX_EMBEDDED_CHARS = 8_000;
const BACKFILL_BATCH_SIZE = 32;
const EMBEDDING_WRITE_CONCURRENCY = 4;

export function embeddedText(text: string): string {
  const cut = text.slice(0, MAX_EMBEDDED_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

export function createThreadEmbedder(
  app: Pick<BaseContext, "config"> & Pick<ThreadsContext, "stores">,
  args: {
    cost: ThreadModelCost;
    modelId: string;
    operation: "conversation_embedding" | "conversation_search_embedding";
  },
): PluginEmbedder {
  const model = args.modelId;
  return {
    model,
    provider: GEN_AI_PROVIDER_NAME,
    async embedTexts(input) {
      return await embedTexts(app, {
        cost: args.cost,
        inputType: input.inputType ?? "document",
        modelId: model,
        operation: args.operation,
        texts: input.texts.map(embeddedText),
      });
    },
  };
}

export function createThreadSearchEmbedder(
  app: Pick<BaseContext, "config"> & Pick<ThreadsContext, "stores">,
  cost: ThreadModelCost,
): PluginEmbedder {
  return createThreadEmbedder(app, {
    cost,
    modelId: app.config.bot.embeddingModelId,
    operation: "conversation_search_embedding",
  });
}

export async function embedThreadQuery(
  embedder: PluginEmbedder,
  text: string,
): Promise<EmbeddingVector> {
  return await embedText(embedder, { inputType: "query", text });
}

interface MetadataItem {
  threadId: string;
  text: string;
  throughSeq: number;
}

function metadataText(title: string | null | undefined, summary: string) {
  return title ? `${title}\n${summary}` : summary;
}

async function writeThreadEmbeddings(
  db: JuniorDatabase,
  rows: Array<{ item: MetadataItem; vector: number[] }>,
  batch: EmbeddingBatch,
): Promise<void> {
  await mapBounded(
    rows,
    (row) => writeThreadEmbedding(db, row, batch),
    EMBEDDING_WRITE_CONCURRENCY,
  );
}

async function writeThreadEmbedding(
  db: JuniorDatabase,
  { item, vector }: { item: MetadataItem; vector: number[] },
  batch: EmbeddingBatch,
): Promise<void> {
  const table = juniorThreadEmbeddings;
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ metadataThroughSeq: juniorThreads.metadataThroughSeq })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, item.threadId))
      .for("share");
    const throughSeq = current?.metadataThroughSeq;
    if (throughSeq === null || throughSeq === undefined) return;
    if (throughSeq < item.throughSeq) return;
    await tx
      .insert(table)
      .values({
        threadId: item.threadId,
        dimensions: batch.dimensions,
        embedding: vector,
        model: batch.model,
        provider: batch.provider,
        throughSeq: item.throughSeq,
      })
      .onConflictDoUpdate({
        target: table.threadId,
        set: {
          dimensions: sql`excluded.dimensions`,
          embedding: sql`excluded.embedding`,
          model: sql`excluded.model`,
          provider: sql`excluded.provider`,
          throughSeq: sql`excluded.through_seq`,
          createdAt: sql`now()`,
        },
        setWhere: sql`${table.throughSeq} is null or ${table.throughSeq} <= excluded.through_seq`,
      });
  });
}

function hasCurrentVector(
  embedder: PluginEmbedder,
  throughSeq: AnyColumn | number,
): SQL | undefined {
  const table = juniorThreadEmbeddings;
  return and(
    eq(table.provider, embedder.provider),
    eq(table.model, embedder.model),
    sql`${table.throughSeq} >= ${throughSeq}`,
  );
}

export async function storeThreadEmbedding(
  db: JuniorDatabase,
  embedder: PluginEmbedder,
  args: { threadId: string; metadata: ThreadMetadata },
): Promise<void> {
  const { summary, throughSeq, title } = args.metadata;
  if (throughSeq === undefined || !summary?.trim()) {
    return;
  }
  const table = juniorThreadEmbeddings;
  const [current] = await db
    .select({ threadId: table.threadId })
    .from(table)
    .where(
      and(
        eq(table.threadId, args.threadId),
        hasCurrentVector(embedder, throughSeq),
      ),
    )
    .limit(1);
  if (current) {
    return;
  }
  const text = metadataText(title, summary);
  const embedding = await embedText(embedder, { inputType: "document", text });
  await writeThreadEmbeddings(
    db,
    [
      {
        item: { threadId: args.threadId, text, throughSeq },
        vector: embedding.vector,
      },
    ],
    {
      dimensions: embedding.vector.length,
      model: embedding.model,
      provider: embedding.provider,
      vectors: [embedding.vector],
    },
  );
}

export async function backfillThreadEmbeddings(args: {
  db: JuniorDatabase;
  deadlineMs: number;
  embedder: PluginEmbedder;
}) {
  const threads = juniorThreads;
  const embeddings = juniorThreadEmbeddings;
  return await refreshEmbeddings<MetadataItem>({
    batchSize: BACKFILL_BATCH_SIZE,
    deadlineMs: args.deadlineMs,
    embedder: args.embedder,
    listMissing: async ({ after, limit }) => {
      const rows = await args.db
        .select({
          threadId: threads.threadId,
          summary: threads.summary,
          throughSeq: threads.metadataThroughSeq,
          title: threads.title,
        })
        .from(threads)
        .leftJoin(
          embeddings,
          and(
            eq(embeddings.threadId, threads.threadId),
            hasCurrentVector(args.embedder, threads.metadataThroughSeq),
          ),
        )
        .where(
          and(
            isNotNull(threads.summary),
            isNotNull(threads.metadataThroughSeq),
            isNull(embeddings.threadId),
            after ? gt(threads.threadId, after.threadId) : undefined,
          ),
        )
        .orderBy(asc(threads.threadId))
        .limit(limit);
      return rows.flatMap((row) =>
        row.summary && row.throughSeq !== null
          ? [
              {
                threadId: row.threadId,
                text: metadataText(row.title, row.summary),
                throughSeq: row.throughSeq,
              },
            ]
          : [],
      );
    },
    write: async (rows, batch) =>
      await writeThreadEmbeddings(args.db, rows, batch),
  });
}

export function threadSimilarity(query: EmbeddingVector): SQL<number | null> {
  const table = juniorThreadEmbeddings;
  const distance = guardedCosineDistance({
    column: table.embedding,
    dimensions: table.dimensions,
    query: query.vector,
    type: "vector",
  });
  return sql<
    number | null
  >`CASE WHEN ${table.provider} = ${query.provider} AND ${table.model} = ${query.model} THEN 1 - ${distance} END`;
}
