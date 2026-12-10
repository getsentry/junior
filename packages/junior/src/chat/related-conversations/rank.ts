/**
 * Rank the open Conversations that may cover the same work as a text, such
 * as a person's first request or a pull request about to open. Search uses
 * the access of the requester Conversation. See `searchConversations`.
 */
import type { AppContext } from "@/app/context-types";
import type { PluginEmbedder, PluginReranker } from "@sentry/junior-plugin-api";
import {
  searchConversations,
  type ConversationSearchResult,
} from "@/conversations/search";

const CANDIDATE_LIMIT = 10;
const MAX_RELATED = 3;
const MAX_QUERY_CHARS = 2_000;
const RECENT_ACTIVITY_MS = 14 * 24 * 60 * 60 * 1_000;
// Lowest reranker score that admits a Conversation. Not tuned for
// Conversation summaries yet. It starts at the floor that Memory recall
// measured with the same reranking model (`chat/memory/recall.ts`).
const MIN_RERANK_SCORE = 0.55;

export interface RelatedWorkRanking {
  candidateCount: number;
  /** Missing when no Conversation was a candidate. */
  maxScore?: number;
  /** The best matches first. */
  results: ConversationSearchResult[];
}

// A child agent has its spawn title before its first Turn completes, and a
// Task never gets a summary.
function rerankDocument(result: ConversationSearchResult): string | undefined {
  const text = [result.title, result.summary].filter(Boolean).join("\n");
  return text || undefined;
}

/**
 * Find at most three open Conversations, active in the last two weeks, whose
 * title and summary the reranker scores as the same work as `query`. The
 * requester's own tree is never a result.
 */
export async function rankRelatedWork(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  input: {
    embedder: PluginEmbedder;
    query: string;
    requesterConversationId: string;
    reranker: PluginReranker;
  },
): Promise<RelatedWorkRanking> {
  const query = input.query.trim().slice(0, MAX_QUERY_CHARS);
  if (!query) return { candidateCount: 0, results: [] };
  const results = await searchConversations(app, app.sql.db(), {
    embedder: input.embedder,
    requesterConversationId: input.requesterConversationId,
    search: {
      afterMs: Date.now() - RECENT_ACTIVITY_MS,
      includeArchived: false,
      limit: CANDIDATE_LIMIT,
      query,
      // Child agents too: work that a person asked for in a long-running
      // root often happens in a Thread under it.
      rootsOnly: false,
    },
  });
  const candidates = results.flatMap((result) => {
    const document = rerankDocument(result);
    return document ? [{ document, result }] : [];
  });
  if (candidates.length === 0) return { candidateCount: 0, results: [] };

  const { scores } = await input.reranker.rerank({
    documents: candidates.map(({ document }) => document),
    query,
  });
  // Sort is stable, so equal scores keep search rank order.
  const top = candidates
    .map(({ result }, index) => ({ result, score: scores[index]! }))
    .filter(({ score }) => score >= MIN_RERANK_SCORE)
    .sort((left, right) => right.score - left.score)
    .slice(0, MAX_RELATED)
    .map(({ result }) => result);
  return {
    candidateCount: candidates.length,
    maxScore: Math.max(...scores),
    results: top,
  };
}
