/**
 * SQL-backed memory store boundary.
 *
 * This module owns row parsing plus visible create/list/search/archive
 * operations. Visibility, expiration, and supersession are enforced before
 * records leave the store.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  is,
  isNull,
  isNotNull,
  like,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  PgAsyncDatabase,
  type AnyPgColumn,
  type PgQueryResultHKT,
} from "drizzle-orm/pg-core";
import * as z from "zod";
import { getSourceKey } from "@sentry/junior-plugin-api";
import { personSourcePlatform } from "@/chat/conversations/kind-behavior";
import {
  juniorMemoryEmbeddings,
  juniorMemoryMemories,
  juniorMemorySignals,
  memoryPrefixDocument,
} from "@/db/schema/memory";
import {
  EMBEDDING_METRIC,
  embeddingDistance,
  embeddingWithinDistance,
  hasHnswIndex,
  hashEmbeddedContent,
  parseEmbeddingBatch,
  sameEmbeddingModel,
  sameEmbeddingSize,
  type MemoryEmbedding,
  type MemoryEmbeddingProvider,
} from "./embedding";
import { withDenseRanks } from "@/search/match-ranking";
import { prefixTsquery } from "@/search/text-match";
import { parseTypedQuery, type TypedQuery } from "@/search/typed-query";
import { rankMemoryMatches, type MemoryMatch } from "./ranking";
import {
  MEMORY_SCOPES,
  MEMORY_SOURCE_PLATFORMS,
  MEMORY_SUBJECT_TYPES,
  MEMORY_KINDS,
  MEMORY_ORIGINS,
  memoryRuntimeContextSchema,
  type MemoryOrigin,
  type MemorySignal,
  type MemoryRuntimeContext,
  type MemorySourcePlatform,
} from "./types";
import { findArchivedWriteKeyMemory, retireMemoryRows } from "./lifecycle";
import {
  deriveMemorySubject,
  publicMemoryScope,
  type ResolvedMemorySubject,
  type ResolvedMemoryScope,
} from "./scope";

const DEFAULT_LIST_LIMIT = 50;
const DEFAULT_SEARCH_LIMIT = 10;
const DEFAULT_EXPIRED_ARCHIVE_LIMIT = 100;
const ADJUDICATION_CANDIDATE_LIMIT = 10;
const ADJUDICATION_VECTOR_LIMIT = 5;
/**
 * Cosine distance cutoff for memories in other Conversations that a fact the
 * Turn says changed may replace. Cosine 0.6 matches Lore's contradiction pairs.
 */
const CHANGED_FACT_MAX_DISTANCE = 0.4;
/** Explicit search overfetch: keep a wider fusion window for tool/CLI search. */
const SEARCH_RETRIEVAL_OVERFETCH = 4;
/**
 * Automatic recall overfetch. Recall already asks for ~20 candidates before the
 * relevance gate, so each hybrid leg only needs a small top-k probe.
 */
const RECALL_RETRIEVAL_OVERFETCH = 2;
/**
 * Absolute ceiling per retrieval leg. Matches the store limit ceiling so a
 * single healthy leg can still fill the caller's requested result window.
 */
const MAX_RETRIEVAL_LEG_CANDIDATES = 200;
/** Smallest HNSW candidate budget. 200 kept the exact top 40 on prod data. */
const HNSW_MIN_CANDIDATES = 200;
/** HNSW candidates per requested result. pgvector caps ef_search at 1,000. */
const HNSW_CANDIDATES_PER_RESULT = 5;
/** Cap ts_rank_cd work after GIN filtering; ranking is not indexable. */
const MAX_LEXICAL_RANK_CANDIDATES = 200;
/** Expand the GIN match window before ts_rank_cd, still under the hard cap. */
const LEXICAL_RANK_WINDOW_MULTIPLIER = 4;
/** Bound query text before embedding / FTS construction. */
const MAX_RETRIEVAL_QUERY_CHARS = 1_500;
const MAX_MEMORY_CONTENT_CHARS = 4_000;
/**
 * Cosine distance cutoff for automatic recall only (not explicit search).
 * Tuned for text-embedding-3-small; retune if the embedding model changes.
 */
const RECALL_MAX_VECTOR_DISTANCE = 0.45;
/** Keep signal rows long enough to weigh recent activity. */
const SIGNAL_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type MemoryDb = PgAsyncDatabase<PgQueryResultHKT>;

/**
 * Narrow the database of a plugin context to the Memory database. Core
 * passes its Postgres database, which holds the Memory tables.
 */
export function memoryDb(db: unknown): MemoryDb {
  if (!is(db, PgAsyncDatabase)) {
    throw new TypeError("Memory needs a Postgres database.");
  }
  return db;
}

const nonEmptyStringSchema = z.string().min(1);
const memoryContentSchema = z
  .string()
  .refine((content) => content.trim().length > 0, {
    message: "Memory content is required.",
  });
const numberSchema = z.number().finite();
const createMemoryInputSchema = z
  .object({
    content: memoryContentSchema,
    expiresAtMs: numberSchema.optional(),
    idempotencyKey: nonEmptyStringSchema,
    kind: z.enum(MEMORY_KINDS),
    origin: z.enum(MEMORY_ORIGINS).optional(),
    /**
     * Set by passive extraction when the Turn's evidence says the fact
     * changed. Only then may a knowledge or procedure memory replace an
     * older one, including one learned in another Conversation.
     */
    statesChange: z.boolean().optional(),
  })
  .strict();
const listMemoriesInputSchema = z
  .object({
    limit: numberSchema.optional(),
  })
  .strict();
const searchMemoriesInputSchema = z
  .object({
    limit: numberSchema.optional(),
    query: nonEmptyStringSchema,
  })
  .strict();
const archiveMemoryInputSchema = z
  .object({
    id: nonEmptyStringSchema,
    reason: nonEmptyStringSchema.optional(),
  })
  .strict();
const archiveExpiredMemoriesInputSchema = z
  .object({
    limit: numberSchema.optional(),
  })
  .strict();
const clockSchema = z.function({ input: [], output: numberSchema }).optional();
const memoryStoreOptionsSchema = z
  .object({
    now: clockSchema,
  })
  .strict();
const optionalNumberSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.coerce.number().optional(),
);
const optionalStringSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.string().optional(),
);
const optionalNonEmptyStringSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.string().min(1).optional(),
);
const memoryRowSchema = z
  .object({
    archivedAtMs: optionalNumberSchema,
    archiveReason: optionalStringSchema,
    content: memoryContentSchema,
    conversationId: optionalNonEmptyStringSchema,
    createdAtMs: z.coerce.number(),
    expiresAtMs: optionalNumberSchema,
    id: z.string().min(1),
    idempotencyKey: optionalStringSchema,
    locationId: optionalNonEmptyStringSchema,
    observedAtMs: z.coerce.number(),
    origin: z.enum(MEMORY_ORIGINS).nullable().optional(),
    searchVector: z.string().optional(),
    scope: z.enum(MEMORY_SCOPES),
    scopeKey: z.string().min(1),
    sourceKey: z.string().min(1),
    sourcePlatform: z.enum(MEMORY_SOURCE_PLATFORMS),
    subjectKey: optionalNonEmptyStringSchema,
    subjectType: z.enum(MEMORY_SUBJECT_TYPES),
    supersededAtMs: optionalNumberSchema,
    supersededById: optionalStringSchema,
    kind: z.enum(MEMORY_KINDS),
  })
  .strict()
  .superRefine((row, ctx) => {
    if (row.subjectType === "general") {
      if (row.subjectKey !== undefined) {
        ctx.addIssue({
          code: "custom",
          message: "General-subject memory rows must not have a subject key.",
          path: ["subjectKey"],
        });
      }
      return;
    }
    if (row.subjectKey === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "User and conversation memory rows require a subject key.",
        path: ["subjectKey"],
      });
    }
  });

function storedMemorySource(
  source: MemoryRuntimeContext["source"],
): MemorySourcePlatform {
  const platform = personSourcePlatform(source);
  if (!platform) {
    throw new Error(`${source.kind} Source cannot own a Memory.`);
  }
  return platform;
}

const memoryRecordSchema = z
  .object({
    archivedAtMs: numberSchema.optional(),
    archiveReason: nonEmptyStringSchema.optional(),
    content: memoryContentSchema,
    conversationId: nonEmptyStringSchema.optional(),
    createdAtMs: numberSchema,
    expiresAtMs: numberSchema.optional(),
    id: nonEmptyStringSchema,
    observedAtMs: numberSchema,
    scope: z.enum(MEMORY_SCOPES),
    subjectType: z.enum(MEMORY_SUBJECT_TYPES),
    supersededAtMs: numberSchema.optional(),
    supersededById: nonEmptyStringSchema.optional(),
    kind: z.enum(MEMORY_KINDS),
  })
  .strict();
const memorySupersessionCandidateSchema = z
  .object({
    content: z.string().min(1),
    id: z.string().min(1),
  })
  .strict();
const memorySupersessionCandidatesSchema = z
  .array(memorySupersessionCandidateSchema)
  .min(1)
  .max(ADJUDICATION_CANDIDATE_LIMIT);
const supersededIdsSchema = z
  .array(z.string().min(1))
  .min(1)
  .max(ADJUDICATION_CANDIDATE_LIMIT);

/** Validated memory comparison input supplied to a supersession decider. */
export const memorySupersessionInputSchema = z
  .object({
    candidate: z
      .object({
        content: z.string().min(1),
        kind: z.enum(MEMORY_KINDS),
        statesChange: z.boolean().optional(),
      })
      .strict(),
    existingMemories: memorySupersessionCandidatesSchema,
    runtimeContext: memoryRuntimeContextSchema,
  })
  .strict();

/**
 * Validated duplicate or supersession decision whose referenced ids must come
 * from the supplied existing memories.
 */
export const memorySupersessionDecisionSchema = z.discriminatedUnion(
  "decision",
  [
    z
      .object({
        decision: z.literal("duplicate"),
        duplicateId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        decision: z.literal("supersedes_old"),
        supersededIds: supersededIdsSchema,
      })
      .strict(),
    z
      .object({
        decision: z.enum(["distinct", "uncertain"]),
      })
      .strict(),
  ],
);

export type MemoryRecord = z.output<typeof memoryRecordSchema>;
export type CreateMemoryInput = z.output<typeof createMemoryInputSchema>;

/** Result of a memory write after idempotency checks. */
export interface CreateMemoryResult {
  created: boolean;
  /** True when this call found the memory previously written for the same input identity. */
  idempotent?: true;
  memory: MemoryRecord;
  /** Memory ids made inactive by this write. */
  supersededIds?: string[];
  /** Memories that this write archived because it states a changed fact. */
  archived?: MemoryRecord[];
}

export type ListMemoriesInput = z.output<typeof listMemoriesInputSchema>;

export type SearchMemoriesInput = z.output<typeof searchMemoriesInputSchema>;

export type ArchiveMemoryInput = z.output<typeof archiveMemoryInputSchema>;

export type ArchiveExpiredMemoriesInput = z.output<
  typeof archiveExpiredMemoriesInputSchema
>;

export interface ArchiveExpiredMemoriesResult {
  archivedCount: number;
}

export type { MemoryEmbeddingProvider } from "./embedding";

export type MemorySupersessionInput = z.output<
  typeof memorySupersessionInputSchema
>;

export type MemorySupersessionDecision = z.output<
  typeof memorySupersessionDecisionSchema
>;

export interface MemorySupersessionDecider {
  /** Classify a new memory against related active memories of the same kind. */
  adjudicateSupersession(
    input: MemorySupersessionInput,
  ): Promise<MemorySupersessionDecision> | MemorySupersessionDecision;
}

export interface MemoryStoreOptions {
  embedder?: MemoryEmbeddingProvider | undefined;
  now?: () => number;
  supersessionDecider?: MemorySupersessionDecider;
}

/** Context-bound storage operations for visible long-term memories. */
export interface MemoryStore {
  /** Archive expired memories visible in the current runtime context. */
  archiveExpiredMemories(
    input?: ArchiveExpiredMemoriesInput,
  ): Promise<ArchiveExpiredMemoriesResult>;
  /** Archive a visible memory in the current runtime context. */
  archiveMemory(input: ArchiveMemoryInput): Promise<MemoryRecord>;
  /** Store a memory about the current User. The Source sets access. */
  createMemory(input: CreateMemoryInput): Promise<CreateMemoryResult>;
  /** Store a memory about the current Conversation. The Source sets access. */
  createConversationMemory(
    input: CreateMemoryInput,
  ): Promise<CreateMemoryResult>;
  /** List active memories visible in the current runtime context. */
  listMemories(input: ListMemoriesInput): Promise<MemoryRecord[]>;
  /**
   * Retrieve a broad relevance-ranked candidate window for automatic recall.
   * Prompt admission remains owned by the recall boundary.
   */
  recallMemories(input: SearchMemoriesInput): Promise<MemoryRecord[]>;
  /** Search active memories visible in the current runtime context. */
  searchMemories(input: SearchMemoriesInput): Promise<MemoryRecord[]>;
}

/** Collapse whitespace the same way for stored, embedded, and searched text. */
export function normalizeContent(content: string): string {
  return content.replace(/\s+/g, " ").trim();
}

function idempotencyAliasId(args: {
  idempotencyKey: string;
  scope: ResolvedMemoryScope;
  targetId: string;
}): string {
  return `alias:${createHash("sha256")
    .update(args.scope.scope)
    .update("\0")
    .update(args.scope.scopeKey)
    .update("\0")
    .update(args.idempotencyKey)
    .update("\0")
    .update(args.targetId)
    .digest("hex")}`;
}

function boundedLimit(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(200, Math.max(1, Math.floor(value)));
}

/** Build the stored key for the Source. */
function sourceKey(ctx: MemoryRuntimeContext): string {
  const key = getSourceKey(ctx.source);
  if (!key) {
    throw new Error("Memory Source has no stable key.");
  }
  return key;
}

/** Parse one SQL row into the public memory projection. */
export function parseMemoryRow(row: unknown): MemoryRecord {
  const parsed = memoryRowSchema.parse(row);
  return memoryRecordSchema.parse({
    id: parsed.id,
    scope: parsed.scope,
    kind: parsed.kind,
    subjectType: parsed.subjectType,
    content: parsed.content,
    ...(parsed.conversationId
      ? { conversationId: parsed.conversationId }
      : undefined),
    observedAtMs: parsed.observedAtMs,
    createdAtMs: parsed.createdAtMs,
    ...(parsed.expiresAtMs !== undefined
      ? { expiresAtMs: parsed.expiresAtMs }
      : undefined),
    ...(parsed.supersededAtMs !== undefined
      ? { supersededAtMs: parsed.supersededAtMs }
      : undefined),
    ...(parsed.supersededById
      ? { supersededById: parsed.supersededById }
      : undefined),
    ...(parsed.archivedAtMs !== undefined
      ? { archivedAtMs: parsed.archivedAtMs }
      : undefined),
    ...(parsed.archiveReason
      ? { archiveReason: parsed.archiveReason }
      : undefined),
  });
}

/** Match public memory. Reads return only public memory. */
function publicScopeFilters(): SQL[] {
  return [
    eq(juniorMemoryMemories.scope, publicMemoryScope.scope),
    eq(juniorMemoryMemories.scopeKey, publicMemoryScope.scopeKey),
  ];
}

/** Build the predicate for active public memory. */
function activeVisiblePredicate(nowMs: number): SQL | undefined {
  return and(
    ...publicScopeFilters(),
    isNull(juniorMemoryMemories.archivedAtMs),
    isNull(juniorMemoryMemories.supersededAtMs),
    isNull(juniorMemoryMemories.supersededById),
    or(
      isNull(juniorMemoryMemories.expiresAtMs),
      gt(juniorMemoryMemories.expiresAtMs, nowMs),
    ),
  );
}

/** Resolve retry attempts for the same scoped write idempotency key. */
interface IdempotencyMatch {
  memory: MemoryRecord;
  outcome: "created" | "duplicate";
}

async function findByIdempotencyKey(args: {
  db: MemoryDb;
  idempotencyKey: string;
  nowMs: number;
  scope: ResolvedMemoryScope;
}): Promise<IdempotencyMatch | undefined> {
  const activeRows = await args.db
    .select()
    .from(juniorMemoryMemories)
    .where(
      and(
        eq(juniorMemoryMemories.scope, args.scope.scope),
        eq(juniorMemoryMemories.scopeKey, args.scope.scopeKey),
        eq(juniorMemoryMemories.idempotencyKey, args.idempotencyKey),
        isNull(juniorMemoryMemories.archivedAtMs),
        isNull(juniorMemoryMemories.supersededAtMs),
        isNull(juniorMemoryMemories.supersededById),
        or(
          isNull(juniorMemoryMemories.expiresAtMs),
          gt(juniorMemoryMemories.expiresAtMs, args.nowMs),
        ),
      ),
    )
    .limit(1);
  if (activeRows[0]) {
    return { memory: parseMemoryRow(activeRows[0]), outcome: "created" };
  }

  const aliasRows = await args.db
    .select({ supersededById: juniorMemoryMemories.supersededById })
    .from(juniorMemoryMemories)
    .where(
      and(
        eq(juniorMemoryMemories.scope, args.scope.scope),
        eq(juniorMemoryMemories.scopeKey, args.scope.scopeKey),
        eq(juniorMemoryMemories.idempotencyKey, args.idempotencyKey),
        isNull(juniorMemoryMemories.archivedAtMs),
        isNotNull(juniorMemoryMemories.supersededAtMs),
        isNotNull(juniorMemoryMemories.supersededById),
        or(
          isNull(juniorMemoryMemories.expiresAtMs),
          gt(juniorMemoryMemories.expiresAtMs, args.nowMs),
        ),
      ),
    )
    .orderBy(
      desc(juniorMemoryMemories.createdAtMs),
      asc(juniorMemoryMemories.id),
    );
  const targetIds = aliasRows.flatMap((alias) =>
    alias.supersededById ? [alias.supersededById] : [],
  );
  if (targetIds.length === 0) {
    return undefined;
  }
  const rows = await args.db
    .select()
    .from(juniorMemoryMemories)
    .where(
      and(
        inArray(juniorMemoryMemories.id, targetIds),
        eq(juniorMemoryMemories.scope, args.scope.scope),
        eq(juniorMemoryMemories.scopeKey, args.scope.scopeKey),
        isNull(juniorMemoryMemories.archivedAtMs),
        isNull(juniorMemoryMemories.supersededAtMs),
        isNull(juniorMemoryMemories.supersededById),
        or(
          isNull(juniorMemoryMemories.expiresAtMs),
          gt(juniorMemoryMemories.expiresAtMs, args.nowMs),
        ),
      ),
    );
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  // The newest alias with a live target wins.
  for (const id of targetIds) {
    const row = rowsById.get(id);
    if (row) {
      return { memory: parseMemoryRow(row), outcome: "duplicate" };
    }
  }
  return undefined;
}

/**
 * Archive a bounded batch of expired active public rows and remove their
 * derived vectors.
 */
async function archiveExpiredMemoryBatch(args: {
  db: MemoryDb;
  idempotencyKey?: string;
  limit?: number | undefined;
  nowMs: number;
}): Promise<ArchiveExpiredMemoriesResult> {
  const filters = publicScopeFilters();
  if (args.idempotencyKey !== undefined) {
    filters.push(eq(juniorMemoryMemories.idempotencyKey, args.idempotencyKey));
  }
  return await archiveExpiredRows({
    db: args.db,
    filters,
    limit: args.limit,
    nowMs: args.nowMs,
  });
}

/**
 * Archive a bounded batch of expired active rows in every scope and remove
 * their derived vectors. Reads already hide expired rows, so this is cleanup
 * that the memory heartbeat owns.
 */
export async function archiveExpiredMemoriesInAllScopes(args: {
  db: MemoryDb;
  limit: number;
  nowMs: number;
}): Promise<ArchiveExpiredMemoriesResult> {
  return await archiveExpiredRows({ ...args, filters: [] });
}

async function archiveExpiredRows(args: {
  db: MemoryDb;
  filters: SQL[];
  limit?: number | undefined;
  nowMs: number;
}): Promise<ArchiveExpiredMemoriesResult> {
  const predicates: SQL[] = [
    ...args.filters,
    isNull(juniorMemoryMemories.archivedAtMs),
    isNull(juniorMemoryMemories.supersededAtMs),
    isNull(juniorMemoryMemories.supersededById),
    lte(juniorMemoryMemories.expiresAtMs, args.nowMs),
  ];

  const archivedIds = await args.db.transaction(async (tx) => {
    const expired = await tx
      .select({ id: juniorMemoryMemories.id })
      .from(juniorMemoryMemories)
      .where(and(...predicates))
      .orderBy(
        asc(juniorMemoryMemories.expiresAtMs),
        asc(juniorMemoryMemories.id),
      )
      .limit(boundedLimit(args.limit, DEFAULT_EXPIRED_ARCHIVE_LIMIT));
    const ids = expired.map((row) => row.id);
    if (ids.length === 0) {
      return [];
    }

    const archived = await tx
      .update(juniorMemoryMemories)
      .set({
        archivedAtMs: args.nowMs,
        archiveReason: "expired",
      })
      .where(and(inArray(juniorMemoryMemories.id, ids), ...predicates))
      .returning({ id: juniorMemoryMemories.id });
    const idsToClean = archived.map((row) => row.id);
    if (idsToClean.length > 0) {
      await tx
        .delete(juniorMemoryEmbeddings)
        .where(inArray(juniorMemoryEmbeddings.memoryId, idsToClean));
    }
    return idsToClean;
  });
  return { archivedCount: archivedIds.length };
}

async function embedOne(
  embedder: MemoryEmbeddingProvider,
  text: string,
  inputType: "document" | "query",
): Promise<MemoryEmbedding> {
  const normalized = normalizeContent(text);
  if (!normalized) {
    throw new Error("Embedding text is required.");
  }
  const result = parseEmbeddingBatch(
    await embedder.embedTexts({ inputType, texts: [normalized] }),
    1,
  );
  const [vector] = result.vectors;
  if (!vector) {
    throw new Error("Embedding provider returned an unexpected vector count.");
  }
  return {
    model: result.model,
    provider: result.provider,
    vector,
  };
}

/** Store the derived vector index; failures must not block memory persistence. */
async function storeEmbedding(args: {
  content: string;
  db: MemoryDb;
  embedder: MemoryEmbeddingProvider | undefined;
  embedding?: MemoryEmbedding | undefined;
  memoryId: string;
  nowMs: number;
}): Promise<void> {
  const target = args.embedding ?? args.embedder;
  if (!target) {
    return;
  }
  try {
    const existing = await args.db
      .select({ memoryId: juniorMemoryEmbeddings.memoryId })
      .from(juniorMemoryEmbeddings)
      .where(
        and(
          eq(juniorMemoryEmbeddings.memoryId, args.memoryId),
          eq(juniorMemoryEmbeddings.provider, target.provider),
          eq(juniorMemoryEmbeddings.model, target.model),
        ),
      )
      .limit(1);
    if (existing[0]) {
      return;
    }
  } catch {
    return;
  }
  let embedding: Awaited<ReturnType<typeof embedOne>>;
  if (args.embedding) {
    embedding = args.embedding;
  } else {
    const embedder = args.embedder;
    if (!embedder) {
      return;
    }
    try {
      embedding = await embedOne(embedder, args.content, "document");
    } catch {
      return;
    }
  }
  try {
    await args.db
      .insert(juniorMemoryEmbeddings)
      .values({
        contentHash: hashEmbeddedContent(args.content),
        createdAtMs: args.nowMs,
        dimensions: embedding.vector.length,
        embedding: embedding.vector,
        memoryId: args.memoryId,
        metric: EMBEDDING_METRIC,
        model: embedding.model,
        provider: embedding.provider,
      })
      .onConflictDoNothing();
  } catch {
    return;
  }
}

function activeScopedSubjectPredicate(args: {
  kind: MemoryRecord["kind"];
  nowMs: number;
  scope: ResolvedMemoryScope;
  subject: ResolvedMemorySubject;
}): SQL {
  const predicate = and(
    eq(juniorMemoryMemories.scope, args.scope.scope),
    eq(juniorMemoryMemories.scopeKey, args.scope.scopeKey),
    eq(juniorMemoryMemories.kind, args.kind),
    eq(juniorMemoryMemories.subjectType, args.subject.subjectType),
    eq(juniorMemoryMemories.subjectKey, args.subject.subjectKey),
    isNull(juniorMemoryMemories.archivedAtMs),
    isNull(juniorMemoryMemories.supersededAtMs),
    isNull(juniorMemoryMemories.supersededById),
    or(
      isNull(juniorMemoryMemories.expiresAtMs),
      gt(juniorMemoryMemories.expiresAtMs, args.nowMs),
    ),
  );
  if (!predicate) {
    throw new Error("Memory duplicate predicate is empty.");
  }
  return predicate;
}

async function findExactDuplicateMemory(args: {
  content: string;
  db: MemoryDb;
  kind: MemoryRecord["kind"];
  nowMs: number;
  scope: ResolvedMemoryScope;
  subject: ResolvedMemorySubject;
}): Promise<MemoryRecord | undefined> {
  const rows = await args.db
    .select()
    .from(juniorMemoryMemories)
    .where(
      and(
        activeScopedSubjectPredicate(args),
        eq(juniorMemoryMemories.content, args.content),
      ),
    )
    .orderBy(
      desc(juniorMemoryMemories.createdAtMs),
      asc(juniorMemoryMemories.id),
    )
    .limit(1);
  return rows[0] ? parseMemoryRow(rows[0]) : undefined;
}

async function rememberDuplicateIdempotency(args: {
  content: string;
  db: MemoryDb;
  duplicate: MemoryRecord;
  idempotencyKey?: string;
  nowMs: number;
  origin?: MemoryOrigin;
  runtimeContext: MemoryRuntimeContext;
  scope: ResolvedMemoryScope;
  subject: ResolvedMemorySubject;
}): Promise<void> {
  if (args.idempotencyKey === undefined) {
    return;
  }
  await args.db
    .insert(juniorMemoryMemories)
    .values({
      content: args.content,
      conversationId: args.runtimeContext.conversationId,
      createdAtMs: args.nowMs,
      expiresAtMs: args.duplicate.expiresAtMs,
      id: idempotencyAliasId({
        idempotencyKey: args.idempotencyKey,
        scope: args.scope,
        targetId: args.duplicate.id,
      }),
      idempotencyKey: args.idempotencyKey,
      locationId: args.runtimeContext.locationId,
      observedAtMs: args.nowMs,
      origin: args.origin ?? null,
      scope: args.scope.scope,
      scopeKey: args.scope.scopeKey,
      sourceKey: sourceKey(args.runtimeContext),
      sourcePlatform: storedMemorySource(args.runtimeContext.source),
      subjectKey: args.subject.subjectKey,
      subjectType: args.subject.subjectType,
      supersededAtMs: args.nowMs,
      supersededById: args.duplicate.id,
      kind: args.duplicate.kind,
    })
    .onConflictDoNothing();
}

/**
 * Log one signal for a memory, then drop that memory's rows for the same
 * signal older than the retention window. Retries with the same key count once.
 */
async function recordMemorySignal(args: {
  db: MemoryDb;
  idempotencyKey: string;
  memoryId: string;
  nowMs: number;
  runtimeContext: MemoryRuntimeContext;
  signal: MemorySignal;
}): Promise<void> {
  await args.db
    .insert(juniorMemorySignals)
    .values({
      conversationId: args.runtimeContext.conversationId,
      idempotencyKey: args.idempotencyKey,
      memoryId: args.memoryId,
      observedAtMs: args.nowMs,
      signal: args.signal,
    })
    .onConflictDoNothing();
  await args.db
    .delete(juniorMemorySignals)
    .where(
      and(
        eq(juniorMemorySignals.memoryId, args.memoryId),
        eq(juniorMemorySignals.signal, args.signal),
        lt(juniorMemorySignals.observedAtMs, args.nowMs - SIGNAL_RETENTION_MS),
      ),
    );
}

/**
 * Select semantic neighbors, then fill the window by recency for unembedded
 * records. `acrossScope` adds close neighbors from other Conversations.
 */
async function listAdjudicationCandidates(args: {
  acrossScope: boolean;
  db: MemoryDb;
  embedding?: MemoryEmbedding;
  kind: MemoryRecord["kind"];
  nowMs: number;
  scope: ResolvedMemoryScope;
  subject: ResolvedMemorySubject;
}): Promise<MemoryRecord[]> {
  const vectorCandidates = args.embedding
    ? await listVectorAdjudicationCandidates({
        db: args.db,
        embedding: args.embedding,
        kind: args.kind,
        nowMs: args.nowMs,
        scope: args.scope,
        subject: args.subject,
      })
    : [];
  const recentCandidates = (
    await args.db
      .select()
      .from(juniorMemoryMemories)
      .where(activeScopedSubjectPredicate(args))
      .orderBy(
        desc(juniorMemoryMemories.createdAtMs),
        asc(juniorMemoryMemories.id),
      )
      .limit(ADJUDICATION_CANDIDATE_LIMIT)
  ).map(parseMemoryRow);
  const scopeCandidates =
    args.acrossScope && args.embedding
      ? (
          await searchVisibleVectorMemories({
            db: args.db,
            embedding: args.embedding,
            filters: [
              eq(juniorMemoryMemories.kind, args.kind),
              eq(juniorMemoryMemories.subjectType, "conversation"),
            ],
            limit: ADJUDICATION_VECTOR_LIMIT,
            maxDistance: CHANGED_FACT_MAX_DISTANCE,
            nowMs: args.nowMs,
          })
        ).map(({ memory }) => memory)
      : [];
  return [
    ...new Map(
      [...scopeCandidates, ...vectorCandidates, ...recentCandidates].map(
        (memory) => [memory.id, memory],
      ),
    ).values(),
  ].slice(0, ADJUDICATION_CANDIDATE_LIMIT);
}

async function listVectorAdjudicationCandidates(args: {
  db: MemoryDb;
  embedding: MemoryEmbedding;
  kind: MemoryRecord["kind"];
  nowMs: number;
  scope: ResolvedMemoryScope;
  subject: ResolvedMemorySubject;
}): Promise<MemoryRecord[]> {
  const distance = embeddingDistance(args.embedding);
  const rows = await args.db
    .select({
      contentHash: juniorMemoryEmbeddings.contentHash,
      distance,
      memory: juniorMemoryMemories,
    })
    .from(juniorMemoryMemories)
    .innerJoin(
      juniorMemoryEmbeddings,
      eq(juniorMemoryEmbeddings.memoryId, juniorMemoryMemories.id),
    )
    .where(
      and(
        activeScopedSubjectPredicate(args),
        sameEmbeddingModel(args.embedding),
      ),
    )
    .orderBy(
      distance,
      desc(juniorMemoryMemories.createdAtMs),
      asc(juniorMemoryMemories.id),
    )
    .limit(ADJUDICATION_VECTOR_LIMIT);
  return rows.flatMap((row) => {
    if (hashEmbeddedContent(row.memory.content) !== row.contentHash) {
      return [];
    }
    return [parseMemoryRow(row.memory)];
  });
}

type AdjudicationResult =
  | { decision: "create" }
  | { decision: "duplicate"; memory: MemoryRecord }
  | { decision: "supersede"; ids: [string, ...string[]] };

/**
 * Normalize a review decision to known duplicate or supersession targets.
 * Only user preferences and facts that the Turn says changed can supersede.
 * Uncertainty, invalid ids, and model failure leave existing memories active.
 */
async function adjudicateCandidate(args: {
  allowSupersession: boolean;
  candidates: MemoryRecord[];
  content: string;
  decider: MemorySupersessionDecider;
  kind: MemoryRecord["kind"];
  runtimeContext: MemoryRuntimeContext;
  statesChange: boolean;
}): Promise<AdjudicationResult> {
  const [firstCandidate, ...remainingCandidates] = args.candidates;
  if (!firstCandidate) {
    return { decision: "create" };
  }
  const existingMemories = [
    { content: firstCandidate.content, id: firstCandidate.id },
    ...remainingCandidates.map((memory) => ({
      content: memory.content,
      id: memory.id,
    })),
  ];
  const candidateIds = new Set(args.candidates.map((memory) => memory.id));
  try {
    const decision = await args.decider.adjudicateSupersession({
      candidate: {
        content: args.content,
        kind: args.kind,
        ...(args.statesChange ? { statesChange: true } : undefined),
      },
      existingMemories,
      runtimeContext: args.runtimeContext,
    });
    if (decision.decision === "duplicate") {
      const memory = args.candidates.find(
        (candidate) => candidate.id === decision.duplicateId,
      );
      return memory
        ? { decision: "duplicate", memory }
        : { decision: "create" };
    }
    if (decision.decision === "supersedes_old" && args.allowSupersession) {
      const ids = decision.supersededIds.filter((id) => candidateIds.has(id));
      const [firstId, ...remainingIds] = ids;
      return firstId
        ? { decision: "supersede", ids: [firstId, ...remainingIds] }
        : { decision: "create" };
    }
    return { decision: "create" };
  } catch {
    return { decision: "create" };
  }
}

/** List active public records. */
async function listVisibleMemories(args: {
  db: MemoryDb;
  limit?: number | undefined;
  nowMs: number;
}): Promise<MemoryRecord[]> {
  const predicate = activeVisiblePredicate(args.nowMs);
  const limit = boundedLimit(args.limit, DEFAULT_LIST_LIMIT);
  const rows = await args.db
    .select()
    .from(juniorMemoryMemories)
    .where(predicate)
    .orderBy(
      desc(juniorMemoryMemories.createdAtMs),
      asc(juniorMemoryMemories.id),
    )
    .limit(limit);
  return rows.map(parseMemoryRow);
}

function normalizeRetrievalQuery(query: string): string {
  const normalized = query.replace(/\s+/g, " ").trim();
  if (normalized.length <= MAX_RETRIEVAL_QUERY_CHARS) {
    return normalized;
  }
  return normalized.slice(0, MAX_RETRIEVAL_QUERY_CHARS).trimEnd();
}

function retrievalLegLimit(limit: number, overfetch: number): number {
  const requested = Math.max(1, limit);
  const withOverfetch = requested * Math.max(1, overfetch);
  // Never return fewer candidates than the caller asked for. A hard overfetch
  // cap below `limit` under-fills when one modality is empty or both overlap.
  return Math.min(
    MAX_RETRIEVAL_LEG_CANDIDATES,
    Math.max(requested, withOverfetch),
  );
}

/**
 * Search a bounded active candidate set with PostgreSQL full-text ranking.
 * A GIN index on `document` finds the matches of `tsquery`, and only a
 * bounded window of the newest ones is ranked.
 */
async function searchVisibleTextMemories(args: {
  db: MemoryDb;
  document: (table: { content: AnyPgColumn; searchVector: AnyPgColumn }) => SQL;
  limit: number;
  nowMs: number;
  tsquery: SQL;
}): Promise<Array<{ memory: MemoryRecord; rank: number }>> {
  const { document, tsquery } = args;
  const predicate = activeVisiblePredicate(args.nowMs);
  // GIN filter first, then rank only a bounded recent match window.
  const candidateLimit = Math.min(
    MAX_LEXICAL_RANK_CANDIDATES,
    args.limit * LEXICAL_RANK_WINDOW_MULTIPLIER,
  );
  const candidates = args.db
    .select()
    .from(juniorMemoryMemories)
    .where(and(predicate, sql`${document(juniorMemoryMemories)} @@ ${tsquery}`))
    .orderBy(
      desc(juniorMemoryMemories.observedAtMs),
      asc(juniorMemoryMemories.id),
    )
    .limit(candidateLimit)
    .as("lexical_candidates");
  const textRank = sql<number>`ts_rank_cd(${document(candidates)}, ${tsquery})`;
  const rows = await args.db
    .select({
      memory: {
        archiveReason: candidates.archiveReason,
        archivedAtMs: candidates.archivedAtMs,
        content: candidates.content,
        conversationId: candidates.conversationId,
        createdAtMs: candidates.createdAtMs,
        expiresAtMs: candidates.expiresAtMs,
        id: candidates.id,
        idempotencyKey: candidates.idempotencyKey,
        kind: candidates.kind,
        observedAtMs: candidates.observedAtMs,
        scope: candidates.scope,
        scopeKey: candidates.scopeKey,
        searchVector: candidates.searchVector,
        sourceKey: candidates.sourceKey,
        sourcePlatform: candidates.sourcePlatform,
        subjectKey: candidates.subjectKey,
        subjectType: candidates.subjectType,
        supersededAtMs: candidates.supersededAtMs,
        supersededById: candidates.supersededById,
      },
      textRank,
    })
    .from(candidates)
    .orderBy(desc(textRank), desc(candidates.observedAtMs), asc(candidates.id))
    .limit(args.limit);
  return withDenseRanks(rows, (row) => Number(row.textRank)).map(
    ({ rank, value: row }) => ({ memory: parseMemoryRow(row.memory), rank }),
  );
}

/** Match the stemmed `english` words of the query, as recall does. */
async function searchVisibleLexicalMemories(args: {
  db: MemoryDb;
  limit: number;
  nowMs: number;
  query: string;
}): Promise<MemoryMatch[]> {
  const query = normalizeRetrievalQuery(args.query);
  if (!query) {
    return [];
  }
  const queryVector = sql`to_tsvector('english', ${query})`;
  const tsquery = sql`(
    SELECT COALESCE(
      string_agg(quote_literal(term), ' | ')::tsquery,
      ''::tsquery
    )
    FROM unnest(tsvector_to_array(${queryVector})) AS query_terms(term)
  )`;
  const matches = await searchVisibleTextMemories({
    db: args.db,
    document: (table) => sql`${table.searchVector}`,
    limit: args.limit,
    nowMs: args.nowMs,
    tsquery,
  });
  return matches.map(({ memory, rank }) => ({ lexical: { rank }, memory }));
}

/**
 * Match typed text: each word of the query starts a `simple` word of the
 * memory, so a half-typed inflected word still matches.
 */
async function searchVisiblePrefixMemories(args: {
  db: MemoryDb;
  limit: number;
  nowMs: number;
  query: TypedQuery;
}): Promise<MemoryMatch[]> {
  const matches = await searchVisibleTextMemories({
    db: args.db,
    document: memoryPrefixDocument,
    limit: args.limit,
    nowMs: args.nowMs,
    tsquery: prefixTsquery(args.query),
  });
  return matches.map(({ memory, rank }) => ({ memory, prefix: { rank } }));
}

interface VectorSearchArgs {
  db: MemoryDb;
  embedding: MemoryEmbedding;
  limit: number;
  maxDistance?: number;
  predicate: SQL | undefined;
}

/** Search every visible vector of the query model. Exact, but reads each one. */
async function searchExactVectorRows(args: VectorSearchArgs) {
  const embedding = args.embedding;
  const distance = embeddingDistance(embedding);
  // Push distance cutoff into SQL so recall does not overfetch weak neighbors.
  const distancePredicate =
    args.maxDistance === undefined
      ? undefined
      : embeddingWithinDistance(embedding, args.maxDistance);
  return await args.db
    .select({
      contentHash: juniorMemoryEmbeddings.contentHash,
      distance,
      memory: juniorMemoryMemories,
    })
    .from(juniorMemoryMemories)
    .innerJoin(
      juniorMemoryEmbeddings,
      eq(juniorMemoryEmbeddings.memoryId, juniorMemoryMemories.id),
    )
    .where(
      and(
        args.predicate,
        sameEmbeddingModel(embedding),
        ...(distancePredicate ? [distancePredicate] : []),
      ),
    )
    .orderBy(
      distance,
      desc(juniorMemoryMemories.createdAtMs),
      asc(juniorMemoryMemories.id),
    )
    .limit(args.limit);
}

/**
 * Take the nearest vectors of the query size from the HNSW index, then apply
 * the model, visibility, and cutoff filters to those candidates only.
 */
async function searchHnswVectorRows(args: VectorSearchArgs) {
  const embedding = args.embedding;
  // Inactive memories and vectors of other models use part of the
  // budget before the filters run, so it is larger than the limit.
  const candidateLimit = Math.max(
    HNSW_MIN_CANDIDATES,
    args.limit * HNSW_CANDIDATES_PER_RESULT,
  );
  return await args.db.transaction(async (tx) => {
    // Stored vectors are TOASTed, and the planner does not cost TOAST reads.
    // So it picks an exact scan of every visible vector over the index. Turn
    // off the other scans for this transaction only. Do not turn on
    // hnsw.iterative_scan: with the cutoff it can scan the whole index.
    await tx.execute(
      sql`SELECT set_config('enable_seqscan', 'off', true), set_config('enable_bitmapscan', 'off', true), set_config('hnsw.ef_search', ${String(candidateLimit)}, true)`,
    );
    // The index predicate must be the only filter, or Postgres does not use
    // the index for the ORDER BY.
    const candidates = tx
      .select({
        contentHash: juniorMemoryEmbeddings.contentHash,
        dimensions: juniorMemoryEmbeddings.dimensions,
        distance: sql<number>`${embeddingDistance(embedding)}`.as("distance"),
        memoryId: juniorMemoryEmbeddings.memoryId,
        metric: juniorMemoryEmbeddings.metric,
        model: juniorMemoryEmbeddings.model,
        provider: juniorMemoryEmbeddings.provider,
      })
      .from(juniorMemoryEmbeddings)
      .where(sameEmbeddingSize(embedding))
      .orderBy(sql`distance`)
      .limit(candidateLimit)
      .as("hnsw_candidates");
    return await tx
      .select({
        contentHash: candidates.contentHash,
        distance: candidates.distance,
        memory: juniorMemoryMemories,
      })
      .from(juniorMemoryMemories)
      .innerJoin(candidates, eq(candidates.memoryId, juniorMemoryMemories.id))
      .where(
        and(
          args.predicate,
          sameEmbeddingModel(embedding, candidates),
          ...(args.maxDistance === undefined
            ? []
            : [lte(candidates.distance, args.maxDistance)]),
        ),
      )
      .orderBy(
        candidates.distance,
        desc(juniorMemoryMemories.createdAtMs),
        asc(juniorMemoryMemories.id),
      )
      .limit(args.limit);
  });
}

/** Search active visible records with pgvector cosine distance. */
async function searchVisibleVectorMemories(args: {
  db: MemoryDb;
  embedding: MemoryEmbedding;
  filters?: SQL[];
  limit: number;
  maxDistance?: number;
  nowMs: number;
}): Promise<MemoryMatch[]> {
  const searchArgs = {
    ...args,
    predicate: and(activeVisiblePredicate(args.nowMs), ...(args.filters ?? [])),
  };
  // The public set is large, so the exact search is slow.
  const rows = hasHnswIndex(args.embedding)
    ? await searchHnswVectorRows(searchArgs)
    : await searchExactVectorRows(searchArgs);
  return withDenseRanks(rows, (row) => Number(row.distance)).flatMap(
    ({ rank, value: row }) => {
      const distanceValue = Number(row.distance);
      if (
        row.distance === null ||
        !Number.isFinite(distanceValue) ||
        hashEmbeddedContent(row.memory.content) !== row.contentHash
      ) {
        return [];
      }
      return [
        {
          memory: parseMemoryRow(row.memory),
          vector: {
            rank,
          },
        },
      ];
    },
  );
}

/**
 * Hybrid retrieval for automatic recall, explicit search, and typed search.
 *
 * Keep both legs parallel and fuse ranks with RRF. Never skip lexical when
 * vectors already hit: that drops exact/token memories and serializes the
 * miss path. Each leg is a hard-capped top-k probe so Postgres work stays
 * bounded even on broad queries.
 */
async function retrieveVisibleMemories(args: {
  db: MemoryDb;
  embedder?: MemoryEmbeddingProvider | undefined;
  input: SearchMemoriesInput;
  nowMs: number;
  /** Typed text, which also matches by word prefix. */
  typed?: TypedQuery | undefined;
  vectorMaxDistance?: number;
}): Promise<MemoryRecord[]> {
  const { db, embedder, nowMs, vectorMaxDistance } = args;
  const input = searchMemoriesInputSchema.parse(args.input);
  const limit = boundedLimit(input.limit, DEFAULT_SEARCH_LIMIT);
  const overfetch =
    vectorMaxDistance === undefined
      ? SEARCH_RETRIEVAL_OVERFETCH
      : RECALL_RETRIEVAL_OVERFETCH;
  const candidateLimit = retrievalLegLimit(limit, overfetch);
  const query = normalizeRetrievalQuery(input.query);
  // A failed embed means lexical-only.
  const vectorMatches = async (): Promise<MemoryMatch[]> => {
    const embedding =
      embedder && query
        ? await embedOne(embedder, query, "query").catch(() => undefined)
        : undefined;
    if (!embedding) {
      return [];
    }
    return await searchVisibleVectorMemories({
      db,
      embedding,
      limit: candidateLimit,
      ...(vectorMaxDistance !== undefined
        ? { maxDistance: vectorMaxDistance }
        : undefined),
      nowMs,
    });
  };
  // Always run both legs in parallel. Conditional lexical skip is unsafe:
  // one in-threshold vector distractor can hide a stronger lexical hit.
  // The lexical leg does not need the embedding, so it starts while it runs.
  const matches = await Promise.all([
    vectorMatches(),
    searchVisibleLexicalMemories({
      db,
      limit: candidateLimit,
      nowMs,
      query: input.query,
    }),
    args.typed
      ? searchVisiblePrefixMemories({
          db,
          limit: candidateLimit,
          nowMs,
          query: args.typed,
        })
      : [],
  ]);
  return rankMemoryMatches(matches.flat(), {
    nowMs,
    // Slight lexical preference protects exact ids/names/timezones on ties.
    ...(vectorMaxDistance === undefined
      ? undefined
      : { lexicalWeight: 1, vectorWeight: 0.85 }),
  })
    .slice(0, limit)
    .map(({ memory }) => memory);
}

/**
 * Search active public memory for text that a person is typing, with the
 * legs, ranking, and vector cutoff of automatic recall, plus a word prefix
 * leg, so a half-typed last word still matches.
 */
export async function searchTypedMemories(args: {
  db: MemoryDb;
  embedder?: MemoryEmbeddingProvider | undefined;
  limit: number;
  nowMs: number;
  query: string;
}): Promise<MemoryRecord[]> {
  return await retrieveVisibleMemories({
    db: args.db,
    embedder: args.embedder,
    input: { limit: args.limit, query: args.query },
    nowMs: args.nowMs,
    typed: parseTypedQuery(args.query),
    vectorMaxDistance: RECALL_MAX_VECTOR_DISTANCE,
  });
}

/** Create a context-bound SQL-backed store for explicit memory operations. */
export function createMemoryStore(
  db: MemoryDb,
  context: MemoryRuntimeContext,
  options: MemoryStoreOptions = {},
): MemoryStore {
  const runtimeContext = memoryRuntimeContextSchema.parse(context);
  const parsedOptions = memoryStoreOptionsSchema.parse({ now: options.now });
  const embedder = options.embedder;
  const supersessionDecider = options.supersessionDecider;
  const getNowMs = parsedOptions.now ?? Date.now;

  async function archiveExpiredVisibleMemories(
    input: ArchiveExpiredMemoriesInput | undefined,
    nowMs: number,
  ): Promise<ArchiveExpiredMemoriesResult> {
    input = archiveExpiredMemoriesInputSchema.parse(input ?? {});
    return await archiveExpiredMemoryBatch({
      db,
      limit: input.limit,
      nowMs,
    });
  }

  async function reuseDuplicateMemory(args: {
    content: string;
    duplicate: MemoryRecord;
    idempotencyKey: string;
    nowMs: number;
    origin?: MemoryOrigin;
    scope: ResolvedMemoryScope;
    subject: ResolvedMemorySubject;
  }): Promise<CreateMemoryResult> {
    await rememberDuplicateIdempotency({
      ...args,
      db,
      runtimeContext,
    });
    await recordMemorySignal({
      db,
      idempotencyKey: args.idempotencyKey,
      memoryId: args.duplicate.id,
      nowMs: args.nowMs,
      runtimeContext,
      signal: "duplicate",
    });
    await storeEmbedding({
      content: args.duplicate.content,
      db,
      embedder,
      memoryId: args.duplicate.id,
      nowMs: args.nowMs,
    });
    return { created: false, memory: args.duplicate };
  }

  /** Persist a memory under the plugin-derived scope and subject. */
  async function createScopedMemory(
    rawInput: CreateMemoryInput,
    subjectType: ResolvedMemorySubject["subjectType"],
  ): Promise<CreateMemoryResult> {
    const input = createMemoryInputSchema.parse(rawInput);
    const nowMs = getNowMs();
    const content = normalizeContent(input.content);
    const scope = publicMemoryScope;
    const subject = deriveMemorySubject(runtimeContext, subjectType);
    if (content.length > MAX_MEMORY_CONTENT_CHARS) {
      throw new Error("Memory content exceeds the maximum length.");
    }
    // An expired row still holds its idempotency key in the unique index, so
    // archive it first. Otherwise a retry with the same key cannot recreate
    // the memory. Other expired rows are left to the heartbeat.
    await archiveExpiredMemoryBatch({
      db,
      idempotencyKey: input.idempotencyKey,
      limit: 1,
      nowMs,
    });
    if (input.idempotencyKey !== undefined) {
      const idempotent = await findByIdempotencyKey({
        db,
        idempotencyKey: input.idempotencyKey,
        nowMs,
        scope,
      });
      if (idempotent) {
        await storeEmbedding({
          content: idempotent.memory.content,
          db,
          embedder,
          memoryId: idempotent.memory.id,
          nowMs,
        });
        return idempotent.outcome === "created"
          ? { created: false, idempotent: true, memory: idempotent.memory }
          : { created: false, memory: idempotent.memory };
      }
      const archivedWrite = await findArchivedWriteKeyMemory(db, {
        idempotencyKey: input.idempotencyKey,
        scope,
      });
      if (archivedWrite) {
        return { created: false, memory: parseMemoryRow(archivedWrite) };
      }
    }

    const exactDuplicate = await findExactDuplicateMemory({
      content,
      db,
      kind: input.kind,
      nowMs,
      scope,
      subject,
    });
    if (exactDuplicate) {
      return await reuseDuplicateMemory({
        content,
        duplicate: exactDuplicate,
        idempotencyKey: input.idempotencyKey,
        nowMs,
        origin: input.origin,
        scope,
        subject,
      });
    }

    let candidateEmbedding: MemoryEmbedding | undefined;
    if (embedder) {
      try {
        candidateEmbedding = await embedOne(embedder, content, "document");
      } catch {
        candidateEmbedding = undefined;
      }
    }
    let supersededIds: string[] = [];
    // A preference replaces the same User's older value. A knowledge or
    // procedure memory replaces an older fact only when the Turn says the fact
    // changed, and then it may replace one from another Conversation.
    const replacesPreference =
      subjectType === "user" && input.kind === "preference";
    const replacesChangedFact =
      subjectType === "conversation" && input.statesChange === true;
    if (
      supersessionDecider &&
      (input.expiresAtMs === undefined || input.expiresAtMs > nowMs)
    ) {
      const candidates = await listAdjudicationCandidates({
        acrossScope: replacesChangedFact,
        db,
        ...(candidateEmbedding ? { embedding: candidateEmbedding } : undefined),
        kind: input.kind,
        nowMs,
        scope,
        subject,
      });
      const adjudication = await adjudicateCandidate({
        allowSupersession: replacesPreference || replacesChangedFact,
        candidates,
        content,
        decider: supersessionDecider,
        kind: input.kind,
        runtimeContext,
        statesChange: replacesChangedFact,
      });
      if (adjudication.decision === "duplicate") {
        return await reuseDuplicateMemory({
          content,
          duplicate: adjudication.memory,
          idempotencyKey: input.idempotencyKey,
          nowMs,
          origin: input.origin,
          scope,
          subject,
        });
      }
      if (adjudication.decision === "supersede") {
        supersededIds = adjudication.ids;
      }
    }

    const id = randomUUID();
    const write = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(juniorMemoryMemories)
        .values({
          content,
          conversationId: runtimeContext.conversationId,
          createdAtMs: nowMs,
          expiresAtMs: input.expiresAtMs,
          id,
          idempotencyKey: input.idempotencyKey,
          locationId: runtimeContext.locationId,
          observedAtMs: nowMs,
          origin: input.origin ?? null,
          scope: scope.scope,
          scopeKey: scope.scopeKey,
          sourceKey: sourceKey(runtimeContext),
          sourcePlatform: storedMemorySource(runtimeContext.source),
          subjectKey: subject.subjectKey,
          subjectType: subject.subjectType,
          kind: input.kind,
        })
        .onConflictDoNothing({
          target: [
            juniorMemoryMemories.scope,
            juniorMemoryMemories.scopeKey,
            juniorMemoryMemories.idempotencyKey,
          ],
          where: sql`${juniorMemoryMemories.idempotencyKey} IS NOT NULL AND ${juniorMemoryMemories.archivedAtMs} IS NULL AND ${juniorMemoryMemories.supersededAtMs} IS NULL AND ${juniorMemoryMemories.supersededById} IS NULL`,
        })
        .returning();
      const insertedMemory = inserted[0];
      if (!insertedMemory || supersededIds.length === 0) {
        return { archived: [], inserted, supersededIds: [] };
      }
      if (replacesChangedFact) {
        // Archive, so the old fact can be restored and shows why it went.
        const archived = await retireMemoryRows(tx, {
          auditKey: input.idempotencyKey ?? insertedMemory.id,
          conversationId: runtimeContext.conversationId,
          filters: [
            eq(juniorMemoryMemories.kind, input.kind),
            eq(juniorMemoryMemories.subjectType, "conversation"),
          ],
          ids: supersededIds,
          nowMs,
          reason: "superseded",
          supersededById: insertedMemory.id,
        });
        return {
          archived: archived.map(parseMemoryRow),
          inserted,
          supersededIds: [],
        };
      }
      const superseded = await tx
        .update(juniorMemoryMemories)
        .set({
          supersededAtMs: nowMs,
          supersededById: insertedMemory.id,
        })
        .where(
          and(
            inArray(juniorMemoryMemories.id, supersededIds),
            activeScopedSubjectPredicate({
              kind: input.kind,
              nowMs,
              scope,
              subject,
            }),
          ),
        )
        .returning({ id: juniorMemoryMemories.id });
      const idsToClean = superseded.map((row) => row.id);
      if (idsToClean.length > 0) {
        await tx
          .delete(juniorMemoryEmbeddings)
          .where(inArray(juniorMemoryEmbeddings.memoryId, idsToClean));
      }
      return { archived: [], inserted, supersededIds: idsToClean };
    });
    if (write.inserted[0]) {
      const memory = parseMemoryRow(write.inserted[0]);
      await storeEmbedding({
        content: memory.content,
        db,
        embedder,
        embedding: candidateEmbedding,
        memoryId: memory.id,
        nowMs,
      });
      return {
        created: true,
        memory,
        ...(write.supersededIds.length > 0
          ? { supersededIds: write.supersededIds }
          : undefined),
        ...(write.archived.length > 0
          ? { archived: write.archived }
          : undefined),
      };
    }

    const idempotent = await findByIdempotencyKey({
      db,
      idempotencyKey: input.idempotencyKey,
      nowMs,
      scope,
    });
    if (!idempotent) {
      throw new Error("Memory idempotency conflict did not resolve.");
    }
    await storeEmbedding({
      content: idempotent.memory.content,
      db,
      embedder,
      memoryId: idempotent.memory.id,
      nowMs,
    });
    return idempotent.outcome === "created"
      ? { created: false, idempotent: true, memory: idempotent.memory }
      : { created: false, memory: idempotent.memory };
  }

  return {
    async archiveExpiredMemories(input) {
      return await archiveExpiredVisibleMemories(input, getNowMs());
    },

    async createMemory(input) {
      return await createScopedMemory(input, "user");
    },

    async createConversationMemory(input) {
      return await createScopedMemory(input, "conversation");
    },

    async listMemories(input) {
      input = listMemoriesInputSchema.parse(input);
      return await listVisibleMemories({
        db,
        limit: input.limit,
        nowMs: getNowMs(),
      });
    },

    async recallMemories(input) {
      return await retrieveVisibleMemories({
        db,
        embedder,
        input,
        nowMs: getNowMs(),
        vectorMaxDistance: RECALL_MAX_VECTOR_DISTANCE,
      });
    },

    async searchMemories(input) {
      return await retrieveVisibleMemories({
        db,
        embedder,
        input,
        nowMs: getNowMs(),
      });
    },

    async archiveMemory(input) {
      input = archiveMemoryInputSchema.parse(input);
      const nowMs = getNowMs();
      const idPrefix = input.id.trim();
      if (!idPrefix) {
        throw new Error("Memory id is required.");
      }
      const rows = await db
        .select()
        .from(juniorMemoryMemories)
        .where(
          and(
            activeVisiblePredicate(nowMs),
            or(
              eq(juniorMemoryMemories.id, idPrefix),
              like(juniorMemoryMemories.id, `${idPrefix}%`),
            ),
          ),
        )
        .orderBy(asc(juniorMemoryMemories.id))
        .limit(2);
      if (rows.length === 0) {
        throw new Error("Memory was not found in the current context.");
      }
      if (rows.length > 1) {
        throw new Error("Memory id prefix is ambiguous.");
      }
      const memory = parseMemoryRow(rows[0]);
      const updated = await db
        .update(juniorMemoryMemories)
        .set({
          archivedAtMs: nowMs,
          archiveReason: input.reason ?? "user_removed",
        })
        .where(eq(juniorMemoryMemories.id, memory.id))
        .returning();
      await db
        .delete(juniorMemoryEmbeddings)
        .where(eq(juniorMemoryEmbeddings.memoryId, memory.id));
      return parseMemoryRow(updated[0]);
    },
  };
}
