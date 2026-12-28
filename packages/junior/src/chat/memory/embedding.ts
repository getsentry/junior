import { createHash } from "node:crypto";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import {
  cosineDistance,
  guardedCosineDistance,
  parseEmbeddingBatch as parseSharedEmbeddingBatch,
  type EmbeddingBatch,
  type EmbeddingVector,
} from "@/db/embeddings";
import { and, eq, sql, type Column, type SQL } from "drizzle-orm";
import { juniorMemoryEmbeddings } from "@/db/schema/memory";
import type { MemoryEmbeddingMetric } from "@/db/memory";
import { MEMORY_EMBEDDING_DIMENSIONS } from "@/db/memory";

export const EMBEDDING_METRIC: MemoryEmbeddingMetric = "cosine";

export type MemoryEmbeddingProvider = PluginEmbedder;

export type MemoryEmbedding = EmbeddingVector;

export function parseEmbeddingBatch(
  raw: unknown,
  textCount: number,
): EmbeddingBatch {
  return parseSharedEmbeddingBatch(raw, {
    dimensions: MEMORY_EMBEDDING_DIMENSIONS,
    textCount,
  });
}

export function hashEmbeddedContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function assertStoredSize(embedding: MemoryEmbedding): void {
  if (
    !MEMORY_EMBEDDING_DIMENSIONS.some(
      (size) => size === embedding.vector.length,
    )
  ) {
    throw new Error("Unsupported embedding vector size.");
  }
}

function vectorSize(embedding: MemoryEmbedding): SQL {
  assertStoredSize(embedding);
  return sql.raw(String(embedding.vector.length));
}

export function embeddingDistance(embedding: MemoryEmbedding): SQL {
  assertStoredSize(embedding);
  return sql`${cosineDistance({
    column: juniorMemoryEmbeddings.embedding,
    query: embedding.vector,
    type: "vector",
  })}`;
}

export function embeddingWithinDistance(
  embedding: MemoryEmbedding,
  maxDistance: number,
): SQL {
  assertStoredSize(embedding);
  return sql`${guardedCosineDistance({
    column: juniorMemoryEmbeddings.embedding,
    dimensions: juniorMemoryEmbeddings.dimensions,
    query: embedding.vector,
    type: "vector",
  })} <= ${maxDistance}`;
}

type EmbeddingModelColumns = Record<
  "dimensions" | "metric" | "model" | "provider",
  Column
>;

export function sameEmbeddingModel(
  embedding: MemoryEmbedding,
  columns: EmbeddingModelColumns = juniorMemoryEmbeddings,
): SQL {
  const condition = and(
    eq(columns.provider, embedding.provider),
    eq(columns.model, embedding.model),
    sql`${columns.dimensions} = ${vectorSize(embedding)}`,
    eq(columns.metric, EMBEDDING_METRIC),
  );
  if (!condition) throw new Error("Embedding model match has no conditions.");
  return condition;
}

const HNSW_INDEX_DIMENSIONS = 1024;

export function hasHnswIndex(embedding: MemoryEmbedding): boolean {
  return embedding.vector.length === HNSW_INDEX_DIMENSIONS;
}

export function sameEmbeddingSize(embedding: MemoryEmbedding): SQL {
  return sql`${juniorMemoryEmbeddings.dimensions} = ${vectorSize(embedding)}`;
}
