import { sql, type SQL } from "drizzle-orm";
import { customType } from "drizzle-orm/pg-core";
import * as z from "zod";
import type {
  PluginEmbedder,
  PluginEmbeddingInputType,
} from "@sentry/junior-plugin-api";

type PgvectorType = "vector" | "halfvec";

function pgvectorColumn(dataType: PgvectorType) {
  return customType<{ data: number[]; driverData: string }>({
    dataType() {
      return dataType;
    },
    toDriver(value) {
      return JSON.stringify(value);
    },
    fromDriver(value) {
      return value.slice(1, -1).split(",").map(Number);
    },
  });
}

export const embeddingVector = pgvectorColumn("vector");

export const embeddingHalfvec = pgvectorColumn("halfvec");

export interface EmbeddingVector {
  model: string;
  provider: string;
  vector: number[];
}

export interface EmbeddingBatch {
  dimensions: number;
  model: string;
  provider: string;
  vectors: number[][];
}

const embeddingResultSchema = z
  .object({
    costUsd: z.number().finite().nonnegative().optional(),
    dimensions: z.number().int().positive(),
    model: z.string().min(1),
    provider: z.string().min(1),
    vectors: z.array(z.array(z.number().finite())),
  })
  .strict();

export function parseEmbeddingBatch(
  raw: unknown,
  args: {
    dimensions?: readonly number[];
    expected?: { model: string; provider: string };
    textCount: number;
  },
): EmbeddingBatch {
  const result = embeddingResultSchema.parse(raw);
  if (args.dimensions && !args.dimensions.includes(result.dimensions)) {
    throw new Error("Unsupported embedding vector size.");
  }
  if (result.vectors.length !== args.textCount) {
    throw new Error("Embedding provider returned an unexpected vector count.");
  }
  if (result.vectors.some((vector) => vector.length !== result.dimensions)) {
    throw new Error("Embedding provider returned an unexpected vector size.");
  }
  if (
    args.expected &&
    (result.provider !== args.expected.provider ||
      result.model !== args.expected.model)
  ) {
    throw new Error(
      `Embedding provider used model ${result.provider}/${result.model}, not ${args.expected.provider}/${args.expected.model}.`,
    );
  }
  return {
    dimensions: result.dimensions,
    model: result.model,
    provider: result.provider,
    vectors: result.vectors,
  };
}

export async function embedText(
  embedder: PluginEmbedder,
  input: { inputType: PluginEmbeddingInputType; text: string },
): Promise<EmbeddingVector> {
  const batch = parseEmbeddingBatch(
    await embedder.embedTexts({
      inputType: input.inputType,
      texts: [input.text],
    }),
    { expected: embedder, textCount: 1 },
  );
  return {
    model: batch.model,
    provider: batch.provider,
    vector: batch.vectors[0]!,
  };
}

function vectorSize(query: readonly number[]): SQL {
  if (query.length === 0) {
    throw new Error("Embedding vector is empty.");
  }
  return sql.raw(String(query.length));
}

export function cosineDistance(args: {
  column: unknown;
  query: readonly number[];
  type: PgvectorType;
}): SQL<number> {
  const size = vectorSize(args.query);
  const type = sql.raw(args.type);
  return sql<number>`(${args.column}::${type}(${size})) <=> ${JSON.stringify(args.query)}::${type}(${size})`;
}

export function guardedCosineDistance(args: {
  column: unknown;
  dimensions: unknown;
  query: readonly number[];
  type: PgvectorType;
}): SQL<number | null> {
  return sql<
    number | null
  >`CASE WHEN ${args.dimensions} = ${vectorSize(args.query)} THEN ${cosineDistance(args)} END`;
}

export interface EmbeddingRefresh {
  done: boolean;
  embedded: number;
}

export async function refreshEmbeddings<TItem extends { text: string }>(args: {
  batchSize: number;
  deadlineMs?: number | undefined;
  dimensions?: readonly number[];
  embedder: PluginEmbedder;
  listMissing(page: {
    after: TItem | undefined;
    limit: number;
  }): Promise<TItem[]>;
  maxItems?: number;
  now?: () => number;
  write(
    rows: Array<{ item: TItem; vector: number[] }>,
    batch: EmbeddingBatch,
  ): Promise<void>;
}): Promise<EmbeddingRefresh> {
  const now = args.now ?? Date.now;
  let after: TItem | undefined;
  let embedded = 0;
  for (;;) {
    const remaining = (args.maxItems ?? Infinity) - embedded;
    if (
      remaining <= 0 ||
      (args.deadlineMs !== undefined && now() >= args.deadlineMs)
    ) {
      return { done: false, embedded };
    }
    // oxlint-disable-next-line no-await-in-loop -- each page starts after the last item of the page before it.
    const page = await args.listMissing({
      after,
      limit: Math.min(args.batchSize, remaining),
    });
    after = page.at(-1);
    if (!after) {
      return { done: true, embedded };
    }
    const items = page.filter((item) => item.text.trim() !== "");
    if (items.length === 0) {
      continue;
    }
    const batch = parseEmbeddingBatch(
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time, so a provider failure keeps the batches stored before it.
      await args.embedder.embedTexts({
        inputType: "document",
        texts: items.map((item) => item.text),
      }),
      {
        ...(args.dimensions ? { dimensions: args.dimensions } : undefined),
        expected: args.embedder,
        textCount: items.length,
      },
    );
    // oxlint-disable-next-line no-await-in-loop -- stores the batch embedded above before the next batch starts.
    await args.write(
      items.map((item, index) => ({ item, vector: batch.vectors[index]! })),
      batch,
    );
    embedded += items.length;
  }
}
