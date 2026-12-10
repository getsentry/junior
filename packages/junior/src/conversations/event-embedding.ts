/**
 * Event search index: lexemes and vectors of each Conversation's searchable
 * events. Each event write raises its Conversation's search watermark, and
 * this registration's heartbeat queues one run for each Conversation that
 * has events above it. Runs skip stored rows, so retries are safe.
 */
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
  juniorConversationEventEmbeddingSkips,
  juniorConversationEventEmbeddings,
  juniorConversationEventLexemes,
  juniorConversationEvents,
} from "@/db/schema";
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import { logInfo, logWarn, withSpan } from "@/chat/logging";
import { withLock } from "@/chat/state/locks";
import {
  advanceSearchWatermark,
  listUnindexedConversations,
  readSearchIndexedSeq,
} from "@/conversation-events/search-watermark";
import { createConversationEmbedder } from "./embedding";
import { seqIn, storeConversationEventLexemes } from "./event-lexemes";
import { eventSearchTextSql } from "./event-search-text";

// About 2,000 tokens. The rest of a long event stays in keyword search.
const MAX_EMBEDDED_CHARS = 8_000;
const MAX_EVENTS_PER_RUN = 256;
const EMBEDDING_BATCH_SIZE = 32;
// How long the event search index of one Conversation stays locked.
const EVENT_INDEX_LOCK_TTL_MS = 10 * 60 * 1_000;
// A run starts another embedding pass of `MAX_EVENTS_PER_RUN` only within
// this budget, well inside the function's time limit.
const EVENT_INDEX_EMBED_BUDGET_MS = 30_000;

/**
 * Lock of the event search index of one Conversation, so two runs do not
 * embed the same events twice. The `junior:event-search:` prefix keeps the
 * key the same in plugin state.
 */
export function eventIndexLockKey(conversationId: string): string {
  return `junior:event-search:index:${conversationId}`;
}

/**
 * Embed the newest events of one Conversation that have lexemes with text and
 * no vector of the embedder's model. An event that the provider rejects for
 * its input gets a skip row, so no later run sends it again. Return how many
 * vectors it stored.
 */
export async function embedConversationEvents(
  db: JuniorDatabase,
  embedder: PluginEmbedder,
  conversationId: string,
  limits: { deadlineMs?: number; maxEvents?: number } = {},
): Promise<number> {
  const events = juniorConversationEvents;
  const embeddings = juniorConversationEventEmbeddings;
  const lexemes = juniorConversationEventLexemes;
  const skips = juniorConversationEventEmbeddingSkips;
  const text = sql<
    string | null
  >`left(${eventSearchTextSql()}, ${MAX_EMBEDDED_CHARS})`;
  const refresh = await refreshEmbeddings<{ seq: number; text: string }>({
    batchSize: EMBEDDING_BATCH_SIZE,
    deadlineMs: limits.deadlineMs,
    embedder,
    maxItems: limits.maxEvents ?? MAX_EVENTS_PER_RUN,
    listMissing: async ({ after, limit }) => {
      // Find the seqs first, so Postgres reads the text of only this page.
      // An event without text has empty lexemes and never gets a vector. The
      // text condition is the predicate of a partial index, so Postgres
      // reads no tsvector.
      const missing = await db
        .select({ seq: lexemes.seq })
        .from(lexemes)
        .where(
          and(
            eq(lexemes.conversationId, conversationId),
            sql`length(${lexemes.lexemes}) > 0`,
            notExists(
              db
                .select({ seq: embeddings.seq })
                .from(embeddings)
                .where(
                  and(
                    eq(embeddings.conversationId, lexemes.conversationId),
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
                    eq(skips.conversationId, lexemes.conversationId),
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
            eq(events.conversationId, conversationId),
            seqIn(missing.map((row) => row.seq)),
          ),
        );
      const textBySeq = new Map(texts.map((row) => [row.seq, row.text]));
      // An event without text stays in the page with empty text, so the
      // next page starts after it. `refreshEmbeddings` skips it.
      return missing.map(({ seq }) => ({
        seq,
        text: textBySeq.get(seq) ?? "",
      }));
    },
    reject: async (item, error) => {
      const [stored] = await db
        .insert(skips)
        .values({ conversationId, reason: error.kind, seq: item.seq })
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
            conversationId,
            dimensions: batch.dimensions,
            embedding: vector,
            model: batch.model,
            provider: batch.provider,
            seq: item.seq,
          })),
        )
        .onConflictDoUpdate({
          target: [embeddings.conversationId, embeddings.seq],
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

// Embed the missing events of one Conversation in runs of
// `MAX_EVENTS_PER_RUN`, newest first, while a run fills its limit and the
// budget lasts. This also embeds recent events again after a model change.
async function embedMissingConversationEvents(
  db: JuniorDatabase,
  embedder: PluginEmbedder,
  conversationId: string,
): Promise<number> {
  const deadlineMs = Date.now() + EVENT_INDEX_EMBED_BUDGET_MS;
  let vectors = 0;
  let stored: number;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each run embeds the events that the run before it left.
    stored = await embedConversationEvents(db, embedder, conversationId);
    vectors += stored;
  } while (stored >= MAX_EVENTS_PER_RUN && Date.now() < deadlineMs);
  return vectors;
}

/**
 * Index the searchable events of one Conversation above its watermark:
 * lexemes, and vectors when `embeddingModelId` is set. Then move the
 * watermark past what is indexed. A limit or a busy index leaves the rest
 * above the watermark, so a later heartbeat starts another run.
 */
export async function indexConversationEvents(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    /** The model that embeds the events. Unset stores only lexemes. */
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
          // Lexemes first: an event gets a vector after its lexemes show
          // that it has text.
          const lexemes = await storeConversationEventLexemes(
            db,
            conversationId,
            { afterSeq: indexedSeq },
          );
          const embedder = args.embeddingModelId
            ? createConversationEmbedder(app, {
                cost: { conversationId },
                modelId: args.embeddingModelId,
                operation: "conversation_embedding",
              })
            : undefined;
          const vectors = embedder
            ? await embedMissingConversationEvents(db, embedder, conversationId)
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

/** The registration name of this core feature. */
export const EVENT_SEARCH_REGISTRATION_NAME = "event-search";

const INDEX_EVENTS_TASK = "indexEvents";
// Each Conversation sends one queue message. The rest wait for the next
// heartbeat.
const MAX_RUNS_PER_HEARTBEAT = 500;
const RUN_SEND_CONCURRENCY = 5;

const indexEventsPayloadSchema = z
  .object({ conversationId: z.string().min(1) })
  .strict();

/**
 * Core registration that indexes Conversation events: lexemes, and vectors
 * when `embeddingModelId` is set. Its heartbeat queues one run for each
 * Conversation with searchable events above its watermark.
 */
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
      await indexConversationEvents(app, {
        conversationId: context.payload.conversationId,
        embeddingModelId: options.embeddingModelId,
      });
    },
  };
  return {
    manifest: {
      name: EVENT_SEARCH_REGISTRATION_NAME,
      displayName: "Event search",
      description: "Lexemes and embeddings for Conversation history search",
    },
    hooks: {
      async heartbeat(context) {
        const conversationIds = await listUnindexedConversations(
          app.sql.db(),
          MAX_RUNS_PER_HEARTBEAT,
        );
        await mapBounded(
          conversationIds,
          async (conversationId) => {
            await context.tasks.start({
              key: `${conversationId}:${context.nowMs}`,
              name: INDEX_EVENTS_TASK,
              payload: { conversationId },
            });
          },
          RUN_SEND_CONCURRENCY,
        );
      },
    },
    tasks: { [INDEX_EVENTS_TASK]: indexEvents },
  };
}
