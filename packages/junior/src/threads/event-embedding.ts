import type {
  PluginEmbedder,
  PluginRegistration,
  PluginStartedTaskDefinition,
} from "@sentry/junior-plugin-api";
import { refreshEmbeddings } from "@/db/embeddings";
import { and, desc, eq, lt, notExists, sql } from "drizzle-orm";
import * as z from "zod";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadEventEmbeddingSkips,
  juniorThreadEventEmbeddings,
  juniorThreadEventLexemes,
  juniorThreadEvents,
} from "@/db/schema";
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import { logInfo, logWarn, withSpan } from "@/chat/logging";
import { withLock } from "@/chat/state/locks";
import {
  advanceSearchWatermark,
  listUnindexedThreads,
  readSearchIndexedSeq,
} from "@/thread-events/search-watermark";
import { createThreadEmbedder } from "./embedding";
import { seqIn, storeThreadEventLexemes } from "./event-lexemes";
import { eventSearchTextSql } from "./event-search-text";

const MAX_EMBEDDED_CHARS = 8_000;
const MAX_EVENTS_PER_RUN = 256;
const EMBEDDING_BATCH_SIZE = 32;
const EVENT_INDEX_LOCK_TTL_MS = 10 * 60 * 1_000;
const EVENT_INDEX_EMBED_BUDGET_MS = 30_000;

export function eventIndexLockKey(threadId: string): string {
  return `junior:event-search:index:${threadId}`;
}

export async function embedThreadEvents(
  db: JuniorDatabase,
  embedder: PluginEmbedder,
  threadId: string,
  limits: { deadlineMs?: number; maxEvents?: number } = {},
): Promise<number> {
  const events = juniorThreadEvents;
  const embeddings = juniorThreadEventEmbeddings;
  const lexemes = juniorThreadEventLexemes;
  const skips = juniorThreadEventEmbeddingSkips;
  const text = sql<
    string | null
  >`left(${eventSearchTextSql()}, ${MAX_EMBEDDED_CHARS})`;
  const refresh = await refreshEmbeddings<{ seq: number; text: string }>({
    batchSize: EMBEDDING_BATCH_SIZE,
    deadlineMs: limits.deadlineMs,
    embedder,
    maxItems: limits.maxEvents ?? MAX_EVENTS_PER_RUN,
    listMissing: async ({ after, limit }) => {
      const missing = await db
        .select({ seq: lexemes.seq })
        .from(lexemes)
        .where(
          and(
            eq(lexemes.threadId, threadId),
            sql`length(${lexemes.lexemes}) > 0`,
            notExists(
              db
                .select({ seq: embeddings.seq })
                .from(embeddings)
                .where(
                  and(
                    eq(embeddings.threadId, lexemes.threadId),
                    eq(embeddings.seq, lexemes.seq),
                    eq(embeddings.provider, embedder.provider),
                    eq(embeddings.model, embedder.model),
                  ),
                ),
            ),
            notExists(
              db
                .select({ seq: skips.seq })
                .from(skips)
                .where(
                  and(
                    eq(skips.threadId, lexemes.threadId),
                    eq(skips.seq, lexemes.seq),
                  ),
                ),
            ),
            after ? lt(lexemes.seq, after.seq) : undefined,
          ),
        )
        .orderBy(desc(lexemes.seq))
        .limit(limit);
      if (missing.length === 0) return [];
      const texts = await db
        .select({ seq: events.seq, text })
        .from(events)
        .where(
          and(
            eq(events.threadId, threadId),
            seqIn(missing.map((row) => row.seq)),
          ),
        );
      const textBySeq = new Map(texts.map((row) => [row.seq, row.text]));
      return missing.map(({ seq }) => ({
        seq,
        text: textBySeq.get(seq) ?? "",
      }));
    },
    reject: async (item, error) => {
      const [stored] = await db
        .insert(skips)
        .values({ threadId, reason: error.kind, seq: item.seq })
        .onConflictDoNothing()
        .returning({ seq: skips.seq });
      if (!stored) return;
      logWarn("event_search.index.event_rejected", {
        "app.event_search.event.seq": item.seq,
        "app.ai.provider_error.kind": error.kind,
        ...(error.status !== undefined
          ? { "app.ai.provider_error.status": error.status }
          : undefined),
      });
    },
    write: async (rows, batch) => {
      await db
        .insert(embeddings)
        .values(
          rows.map(({ item, vector }) => ({
            threadId,
            dimensions: batch.dimensions,
            embedding: vector,
            model: batch.model,
            provider: batch.provider,
            seq: item.seq,
          })),
        )
        .onConflictDoUpdate({
          target: [embeddings.threadId, embeddings.seq],
          set: {
            dimensions: sql`excluded.dimensions`,
            embedding: sql`excluded.embedding`,
            model: sql`excluded.model`,
            provider: sql`excluded.provider`,
            createdAt: sql`now()`,
          },
        });
    },
  });
  return refresh.embedded;
}

async function embedMissingThreadEvents(
  db: JuniorDatabase,
  embedder: PluginEmbedder,
  threadId: string,
): Promise<number> {
  const deadlineMs = Date.now() + EVENT_INDEX_EMBED_BUDGET_MS;
  let vectors = 0;
  let stored: number;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each run embeds the events that the run before it left.
    stored = await embedThreadEvents(db, embedder, threadId);
    vectors += stored;
  } while (stored >= MAX_EVENTS_PER_RUN && Date.now() < deadlineMs);
  return vectors;
}

export async function indexThreadEvents(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    embeddingModelId: string | undefined;
  },
): Promise<void> {
  const { conversationId } = args;
  await withSpan(
    "event_search.index",
    "event_search.index",
    { conversationId },
    async (setSpanAttributes) => {
      const attempt = await withLock(
        app.state,
        eventIndexLockKey(conversationId),
        async () => {
          const db = app.sql.db();
          const indexedSeq = await readSearchIndexedSeq(db, conversationId);
          if (indexedSeq === undefined) return;
          const lexemes = await storeThreadEventLexemes(db, conversationId, {
            afterSeq: indexedSeq,
          });
          const embedder = args.embeddingModelId
            ? createThreadEmbedder(app, {
                cost: { conversationId },
                modelId: args.embeddingModelId,
                operation: "conversation_embedding",
              })
            : undefined;
          const vectors = embedder
            ? await embedMissingThreadEvents(db, embedder, conversationId)
            : 0;
          const watermark = await advanceSearchWatermark(
            app.sql,
            conversationId,
            embedder,
          );
          setSpanAttributes({
            "app.event_search.index.lexeme.count": lexemes,
            "app.event_search.index.vector.count": vectors,
            "app.event_search.index.capped":
              !!watermark && watermark.indexedSeq < watermark.lastSearchableSeq,
          });
          logInfo("event_search.index.completed", {
            conversationId,
            embedded: vectors,
            lexemes,
          });
        },
        { ttlMs: EVENT_INDEX_LOCK_TTL_MS },
      );
      setSpanAttributes({
        "app.event_search.index.lock.acquired": attempt.acquired,
      });
    },
  );
}

export const EVENT_SEARCH_REGISTRATION_NAME = "event-search";

const INDEX_EVENTS_TASK = "indexEvents";
const MAX_RUNS_PER_HEARTBEAT = 500;
const RUN_SEND_CONCURRENCY = 5;

const indexEventsPayloadSchema = z
  .object({ conversationId: z.string().min(1) })
  .strict();

export function eventSearchRegistration(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  options: {
    embeddingModelId: string | undefined;
  },
): PluginRegistration {
  const indexEvents: PluginStartedTaskDefinition<
    typeof indexEventsPayloadSchema
  > = {
    payload: indexEventsPayloadSchema,
    async run(context) {
      await indexThreadEvents(app, {
        conversationId: context.payload.conversationId,
        embeddingModelId: options.embeddingModelId,
      });
    },
  };
  return {
    manifest: {
      name: EVENT_SEARCH_REGISTRATION_NAME,
      displayName: "Event search",
      description: "Lexemes and embeddings for Thread history search",
    },
    hooks: {
      async heartbeat(context) {
        const threadIds = await listUnindexedThreads(
          app.sql.db(),
          MAX_RUNS_PER_HEARTBEAT,
        );
        await mapBounded(
          threadIds,
          async (threadId) => {
            await context.tasks.start({
              key: `${threadId}:${context.nowMs}`,
              name: INDEX_EVENTS_TASK,
              payload: { conversationId: threadId },
            });
          },
          RUN_SEND_CONCURRENCY,
        );
      },
    },
    tasks: { [INDEX_EVENTS_TASK]: indexEvents },
  };
}
