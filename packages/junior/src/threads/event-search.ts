import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { SubqueryWithSelection } from "drizzle-orm/pg-core";
import {
  bm25InverseDocumentFrequency,
  bm25NormalizedFrequency,
  bm25Saturation,
} from "@/search/bm25";
import { fuseRankedLists } from "@/search/rank-fusion";
import type { JuniorDatabase } from "@/db/db";
import { setSpanAttributes } from "@/chat/logging";
import {
  juniorThreadEventEmbeddings,
  juniorThreadEventLexemes,
  juniorThreadEvents,
} from "@/db/schema";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { guardedCosineDistance } from "@/db/embeddings";
import { embedThreadQuery } from "./embedding";
import { lexemesSql, searchedEventTextSql, seqIn } from "./event-lexemes";
import { SEARCHABLE_EVENT_TYPES } from "@/thread-events/search-watermark";
import { callsToolSql, eventExcerpt, excerptTerms } from "./event-search-text";
import type { ThreadEvent, KnownThreadEventType } from "./history";
import { eventFromRow } from "./sql/history";

const MAX_COMPUTED_EVENTS = 20_000;
const CANDIDATES_PER_LEG = 100;
const RECORDED_MEANING_CANDIDATES = 10;
const MAX_MEANING_DISTANCE = 0.7;
const BM25_B = 0.75;
const TOOL_CALL_WEIGHT = 0.5;

export const DEFAULT_EVENT_SEARCH_LIMIT = 25;

export interface ThreadEventTextSearch {
  afterSeq?: number;
  beforeSeq?: number;
  conversationId: string;
  currentTurnId?: string;
  embedder?: PluginEmbedder;
  limit: number;
  query: string;
  types?: readonly KnownThreadEventType[];
}

export interface ThreadEventTextMatch {
  event: ThreadEvent;
  excerpt: string;
}

export interface KeywordCandidate {
  length: number;
  seq: number;
  termFrequencies: Record<string, number>;
}

export function rankKeywordCandidates(
  candidates: readonly KeywordCandidate[],
  searchedEvents: number,
): number[] {
  if (candidates.length === 0) return [];
  const documentFrequency = new Map<string, number>();
  for (const candidate of candidates) {
    for (const term of Object.keys(candidate.termFrequencies)) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const total = Math.max(searchedEvents, candidates.length);
  const meanLength =
    candidates.reduce((sum, candidate) => sum + candidate.length, 0) /
    candidates.length;
  const score = (candidate: KeywordCandidate) =>
    Object.entries(candidate.termFrequencies).reduce((sum, [term, tf]) => {
      const idf = bm25InverseDocumentFrequency(
        total,
        documentFrequency.get(term) ?? 0,
      );
      const frequency = bm25NormalizedFrequency(
        tf,
        candidate.length,
        meanLength,
        BM25_B,
      );
      return sum + idf * bm25Saturation(frequency);
    }, 0);
  return candidates
    .map((candidate) => ({ seq: candidate.seq, score: score(candidate) }))
    .sort((left, right) => right.score - left.score || right.seq - left.seq)
    .map(({ seq }) => seq);
}

export function fuseEventRanks(
  lists: readonly (readonly number[])[],
  toolCalls: ReadonlySet<number> = new Set(),
): number[] {
  const ranked = lists.flatMap((list) => {
    const entries = list.map((seq, index) => ({ item: seq, rank: index + 1 }));
    return [
      entries.filter((entry) => !toolCalls.has(entry.item)),
      entries.filter((entry) => toolCalls.has(entry.item)),
    ];
  });
  return fuseRankedLists(ranked, {
    key: (seq) => seq,
    tiebreak: (left, right) => right - left,
    weights: ranked.map((_, index) => (index % 2 ? TOOL_CALL_WEIGHT : 1)),
  });
}

async function searchBounds(
  db: JuniorDatabase,
  search: ThreadEventTextSearch,
  types: readonly string[],
): Promise<{ bounds: SQL | undefined; turnStartedSeq?: number }> {
  const events = juniorThreadEvents;
  const turn =
    search.currentTurnId === undefined
      ? undefined
      : await notTurnInput(db, search.conversationId, search.currentTurnId);
  return {
    bounds: and(
      eq(events.conversationId, search.conversationId),
      inArray(events.type, [...types]),
      search.afterSeq === undefined
        ? undefined
        : gt(events.seq, search.afterSeq),
      search.beforeSeq === undefined
        ? undefined
        : lt(events.seq, search.beforeSeq),
      turn?.filter,
    ),
    ...(turn ? { turnStartedSeq: turn.startedSeq } : undefined),
  };
}

async function notTurnInput(
  db: JuniorDatabase,
  conversationId: string,
  turnId: string,
): Promise<{ filter: SQL; startedSeq: number } | undefined> {
  const events = juniorThreadEvents;
  const [started] = await db
    .select({
      seq: events.seq,
      inputMessageIds: sql<string[]>`${events.payload}->'inputMessageIds'`,
    })
    .from(events)
    .where(
      and(
        eq(events.conversationId, conversationId),
        eq(events.type, "turn_started"),
        eq(sql`${events.payload}->>'turnId'`, turnId),
      ),
    )
    .limit(1);
  if (!started) return undefined;
  return {
    filter: not(
      or(
        and(eq(events.type, "user_message"), gt(events.seq, started.seq)),
        and(
          inArray(events.type, ["message", "message_updated"]),
          inArray(
            sql`${events.payload}->>'messageId'`,
            started.inputMessageIds,
          ),
        ),
      )!,
    ),
    startedSeq: started.seq,
  };
}

const RESULT_KINDS = [
  "assistant_message",
  "message",
  "tool_call",
  "tool_result",
  "user_message",
] as const;

function resultKind(
  type: string,
  callsTool: boolean,
): (typeof RESULT_KINDS)[number] {
  if (callsTool) return "tool_call";
  switch (type) {
    case "assistant_message":
    case "tool_result":
    case "user_message":
      return type;
    default:
      return "message";
  }
}

function resultMixAttributes(
  prefix: "result" | "top5",
  results: readonly { seq: number; type: string }[],
  toolCalls: ReadonlySet<number>,
  turnStartedSeq: number | undefined,
): Record<string, number> {
  const counts = Object.fromEntries(
    RESULT_KINDS.map((kind) => [`app.event_search.${prefix}.${kind}.count`, 0]),
  );
  for (const result of results) {
    counts[
      `app.event_search.${prefix}.${resultKind(result.type, toolCalls.has(result.seq))}.count`
    ]! += 1;
  }
  if (turnStartedSeq !== undefined) {
    counts[`app.event_search.${prefix}.current_turn.count`] = results.filter(
      (result) => result.seq > turnStartedSeq,
    ).length;
  }
  return counts;
}

async function toolCallSeqs(
  db: JuniorDatabase,
  conversationId: string,
  seqs: readonly number[],
): Promise<Set<number>> {
  if (seqs.length === 0) return new Set();
  const events = juniorThreadEvents;
  const rows = await db
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.conversationId, conversationId),
        inArray(events.seq, [...seqs]),
        callsToolSql(),
      ),
    );
  return new Set(rows.map((row) => row.seq));
}

async function keywordRanks(
  db: JuniorDatabase,
  search: ThreadEventTextSearch,
  bounds: SQL | undefined,
): Promise<{ candidates: number; computed: number; seqs: number[] }> {
  const events = juniorThreadEvents;
  const stored = juniorThreadEventLexemes;
  const storedRow = and(
    eq(stored.conversationId, events.conversationId),
    eq(stored.seq, events.seq),
  );
  const queryVector = lexemesSql(search.query);
  const tsquery = sql`regexp_replace(strip(${queryVector})::text, ''' ''', ''' | ''', 'g')::tsquery`;
  const storedDocuments = db
    .select({
      seq: events.seq,
      searchVector: sql`${stored.lexemes}`.as("search_vector"),
    })
    .from(stored)
    .innerJoin(events, storedRow)
    .where(and(bounds, sql`${stored.lexemes} @@ ${tsquery}`))
    .as("stored_events");
  const unstored = await db
    .select({ seq: events.seq })
    .from(events)
    .leftJoin(stored, storedRow)
    .where(and(bounds, isNull(stored.seq)))
    .orderBy(desc(events.seq))
    .limit(MAX_COMPUTED_EVENTS);
  const computedDocuments = db
    .select({
      seq: events.seq,
      searchVector: sql`${lexemesSql(searchedEventTextSql())}`.as(
        "search_vector",
      ),
    })
    .from(events)
    .where(
      and(
        eq(events.conversationId, search.conversationId),
        seqIn(unstored.map((row) => row.seq)),
      ),
    )
    .limit(MAX_COMPUTED_EVENTS)
    .as("computed_events");
  const [storedCandidates, computedCandidates, [searched]] = await Promise.all([
    keywordCandidates(db, storedDocuments, queryVector),
    unstored.length === 0
      ? []
      : keywordCandidates(db, computedDocuments, queryVector, tsquery),
    db.select({ total: count() }).from(events).where(bounds),
  ]);
  const candidates = [...storedCandidates, ...computedCandidates];
  return {
    candidates: candidates.length,
    computed: unstored.length,
    seqs: rankKeywordCandidates(candidates, searched?.total ?? 0).slice(
      0,
      CANDIDATES_PER_LEG,
    ),
  };
}

async function keywordCandidates(
  db: JuniorDatabase,
  documents: SubqueryWithSelection<
    {
      seq: typeof juniorThreadEvents.seq;
      searchVector: SQL.Aliased<unknown>;
    },
    string
  >,
  queryVector: SQL,
  tsquery?: SQL,
): Promise<KeywordCandidate[]> {
  const rows = await db
    .select({
      seq: documents.seq,
      length: sql<number>`length(${documents.searchVector})`,
      termFrequencies: sql<Record<string, number>>`(
        SELECT coalesce(jsonb_object_agg(lexeme, coalesce(cardinality(positions), 1)), '{}'::jsonb)
        FROM unnest(ts_filter(setweight(${documents.searchVector}, 'A', tsvector_to_array(${queryVector})), '{a}'))
      )`,
    })
    .from(documents)
    .where(tsquery ? sql`${documents.searchVector} @@ ${tsquery}` : undefined);
  return rows.map((row) => ({ ...row, length: Number(row.length) }));
}

async function meaningRanks(
  db: JuniorDatabase,
  search: ThreadEventTextSearch,
  bounds: SQL | undefined,
): Promise<{ candidates?: string; seqs: number[]; topDistance?: number }> {
  if (!search.embedder) return { seqs: [] };
  const query = await embedThreadQuery(search.embedder, search.query);
  const events = juniorThreadEvents;
  const embeddings = juniorThreadEventEmbeddings;
  const distance = guardedCosineDistance({
    column: embeddings.embedding,
    dimensions: embeddings.dimensions,
    query: query.vector,
    type: "halfvec",
  });
  const rows = await db
    .select({ seq: embeddings.seq, distance })
    .from(embeddings)
    .innerJoin(
      events,
      and(
        eq(events.conversationId, embeddings.conversationId),
        eq(events.seq, embeddings.seq),
      ),
    )
    .where(
      and(
        bounds,
        eq(embeddings.provider, query.provider),
        eq(embeddings.model, query.model),
        eq(embeddings.dimensions, query.vector.length),
        lte(distance, MAX_MEANING_DISTANCE),
      ),
    )
    .orderBy(distance)
    .limit(CANDIDATES_PER_LEG);
  const top = rows[0];
  return {
    seqs: rows.map((row) => row.seq),
    ...(top
      ? {
          candidates: rows
            .slice(0, RECORDED_MEANING_CANDIDATES)
            .map((row) => `${row.seq}:${Number(row.distance).toFixed(4)}`)
            .join(","),
          topDistance: Number(top.distance),
        }
      : undefined),
  };
}

export async function searchThreadEventText(
  db: JuniorDatabase,
  search: ThreadEventTextSearch,
): Promise<ThreadEventTextMatch[]> {
  const types = SEARCHABLE_EVENT_TYPES.filter(
    (type) => !search.types || search.types.includes(type),
  );
  if (types.length === 0) return [];
  const { bounds, turnStartedSeq } = await searchBounds(db, search, types);
  const timed = async <T>(work: Promise<T>) => {
    const startedAt = Date.now();
    const result = await work;
    return { ...result, ms: Date.now() - startedAt };
  };
  const [keyword, meaning] = await Promise.all([
    timed(keywordRanks(db, search, bounds)),
    timed(meaningRanks(db, search, bounds)),
  ]);
  const toolCalls = await toolCallSeqs(db, search.conversationId, [
    ...new Set([...keyword.seqs, ...meaning.seqs]),
  ]);
  const seqs = fuseEventRanks([keyword.seqs, meaning.seqs], toolCalls).slice(
    0,
    search.limit,
  );
  setSpanAttributes({
    "app.event_search.conversation.id": search.conversationId,
    "app.event_search.keyword.candidate.count": keyword.candidates,
    "app.event_search.keyword.computed.count": keyword.computed,
    "app.event_search.keyword_ms": keyword.ms,
    "app.event_search.result.count": seqs.length,
    ...(search.embedder
      ? {
          "app.event_search.meaning.candidate.count": meaning.seqs.length,
          "app.event_search.meaning.candidates": meaning.candidates,
          "app.event_search.meaning.top_distance": meaning.topDistance,
          "app.event_search.meaning_ms": meaning.ms,
        }
      : undefined),
  });
  if (seqs.length === 0) return [];
  const events = juniorThreadEvents;
  const rows = await db
    .select({
      row: events,
      text: searchedEventTextSql(),
    })
    .from(events)
    .where(
      and(
        eq(events.conversationId, search.conversationId),
        inArray(events.seq, seqs),
      ),
    );
  const bySeq = new Map(rows.map((row) => [row.row.seq, row]));
  const results = seqs.flatMap((seq) => {
    const row = bySeq.get(seq)?.row;
    return row ? [row] : [];
  });
  setSpanAttributes({
    ...resultMixAttributes("result", results, toolCalls, turnStartedSeq),
    ...resultMixAttributes(
      "top5",
      results.slice(0, 5),
      toolCalls,
      turnStartedSeq,
    ),
  });
  const terms = excerptTerms(search.query);
  return results.map((row) => ({
    event: eventFromRow(row),
    excerpt: eventExcerpt(bySeq.get(row.seq)?.text ?? "", terms),
  }));
}
