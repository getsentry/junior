/**
 * One embedding per Conversation: a derived index for semantic Conversation
 * search. Its text is the Conversation metadata: the title and summary.
 * A search compares only vectors of the same provider, model, and size as
 * its query. The metadata task stores the vector of each new summary. The
 * heartbeat backfill stores the vectors that a model change or a failed
 * task left out.
 */
import type { AppContext } from "@/app/context-types";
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

// About 2,000 tokens, well inside the input limit of each supported model.
const MAX_EMBEDDED_CHARS = 8_000;
const BACKFILL_BATCH_SIZE = 32;
const EMBEDDING_WRITE_CONCURRENCY = 4;

/**
 * Cut text to the embedding input limit. The limit counts UTF-16 code units,
 * so a cut can land inside an emoji. The cut drops that half, because the
 * provider rejects a text with a lone surrogate.
 */
export function embeddedText(text: string): string {
  const cut = text.slice(0, MAX_EMBEDDED_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Create the embedder of the `modelId` model that charges its cost to `cost`. */
export function createThreadEmbedder(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    cost: ThreadModelCost;
    /** The bot's `embeddingModelId`. */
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

/** Embed a search query for `threadSimilarity`. */
export async function embedThreadQuery(
  embedder: PluginEmbedder,
  text: string,
): Promise<EmbeddingVector> {
  return await embedText(embedder, { inputType: "query", text });
}

interface MetadataItem {
  conversationId: string;
  text: string;
  throughSeq: number;
}

function metadataText(title: string | null | undefined, summary: string) {
  return title ? `${title}\n${summary}` : summary;
}

/**
 * Store one batch of metadata vectors. A row is replaced only by a vector of
 * the same or newer metadata, so an older Turn never replaces a newer vector,
 * and a backfill can replace a vector of another model.
 *
 * A vector is stored only while its Conversation still has that or newer
 * metadata. The share lock on the Conversation row holds until the insert
 * commits. Purge clears the metadata with an update before it deletes the
 * embeddings, so it either waits for this insert and then deletes it, or
 * runs first and this write skips the Conversation. Each Conversation gets
 * its own transaction, so a write holds one row lock and cannot deadlock with
 * a purge that locks a tree's rows in another order.
 */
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
      .where(eq(juniorThreads.conversationId, item.conversationId))
      .for("share");
    const throughSeq = current?.metadataThroughSeq;
    if (throughSeq === null || throughSeq === undefined) return;
    if (throughSeq < item.throughSeq) return;
    await tx
      .insert(table)
      .values({
        conversationId: item.conversationId,
        dimensions: batch.dimensions,
        embedding: vector,
        model: batch.model,
        provider: batch.provider,
        throughSeq: item.throughSeq,
      })
      .onConflictDoUpdate({
        target: table.conversationId,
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

/** Whether a stored row is the embedder's vector of this or newer metadata. */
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

/**
 * Store the Conversation embedding of stored Conversation metadata. Skip it
 * when the Conversation already has a vector of the embedder's model for this
 * or newer metadata, so a task retry embeds once.
 */
export async function storeThreadEmbedding(
  db: JuniorDatabase,
  embedder: PluginEmbedder,
  args: { conversationId: string; metadata: ThreadMetadata },
): Promise<void> {
  const { summary, throughSeq, title } = args.metadata;
  if (throughSeq === undefined || !summary?.trim()) {
    return;
  }
  const table = juniorThreadEmbeddings;
  const [current] = await db
    .select({ conversationId: table.conversationId })
    .from(table)
    .where(
      and(
        eq(table.conversationId, args.conversationId),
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
        item: { conversationId: args.conversationId, text, throughSeq },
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

/**
 * Embed the metadata of each Conversation that has no vector of the
 * embedder's model for it, in Conversation id order. Return whether no such
 * Conversation was left, and how many it embedded.
 */
export async function backfillThreadEmbeddings(args: {
  db: JuniorDatabase;
  deadlineMs: number;
  embedder: PluginEmbedder;
}) {
  const conversations = juniorThreads;
  const embeddings = juniorThreadEmbeddings;
  return await refreshEmbeddings<MetadataItem>({
    batchSize: BACKFILL_BATCH_SIZE,
    deadlineMs: args.deadlineMs,
    embedder: args.embedder,
    listMissing: async ({ after, limit }) => {
      const rows = await args.db
        .select({
          conversationId: conversations.conversationId,
          summary: conversations.summary,
          throughSeq: conversations.metadataThroughSeq,
          title: conversations.title,
        })
        .from(conversations)
        .leftJoin(
          embeddings,
          and(
            eq(embeddings.conversationId, conversations.conversationId),
            hasCurrentVector(args.embedder, conversations.metadataThroughSeq),
          ),
        )
        .where(
          and(
            isNotNull(conversations.summary),
            isNotNull(conversations.metadataThroughSeq),
            isNull(embeddings.conversationId),
            after
              ? gt(conversations.conversationId, after.conversationId)
              : undefined,
          ),
        )
        .orderBy(asc(conversations.conversationId))
        .limit(limit);
      return rows.flatMap((row) =>
        row.summary && row.throughSeq !== null
          ? [
              {
                conversationId: row.conversationId,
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

/**
 * Cosine similarity of the stored vector to a query vector. Null for a
 * vector of another model or size.
 */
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
