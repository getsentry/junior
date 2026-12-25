import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { PluginDecider, PluginEmbedder } from "@sentry/junior-plugin-api";
import { searchThreads, type ThreadSearchResult } from "@/threads/search";

const CANDIDATE_LIMIT = 10;
const MAX_RELATED = 3;
const MAX_QUERY_CHARS = 2_000;
const RECENT_ACTIVITY_MS = 14 * 24 * 60 * 60 * 1_000;
const MIN_RELATED_PROBABILITY = 0.5;
const RELATED_QUESTION = {
  instructions:
    "The state is a new request to an assistant. `candidate` is the title and summary of an earlier piece of work. Is that work about what the request asks for?",
  criteria: {
    true: "The earlier work has the same problem, or facts, decisions, or open work that the request needs.",
    false:
      "It only shares words or a broad topic with the request, or the request needs no earlier work.",
  },
};

export interface RelatedWorkRanking {
  candidateCount: number;
  maxScore?: number;
  results: ThreadSearchResult[];
}

function candidateText(result: ThreadSearchResult): string | undefined {
  const text = [result.title, result.summary].filter(Boolean).join("\n");
  return text || undefined;
}

export async function rankRelatedWork(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  input: {
    decider: PluginDecider;
    embedder: PluginEmbedder;
    query: string;
    requesterThreadId: string;
  },
): Promise<RelatedWorkRanking> {
  const query = input.query.trim().slice(0, MAX_QUERY_CHARS);
  if (!query) return { candidateCount: 0, results: [] };
  const results = await searchThreads(app, app.sql.db(), {
    embedder: input.embedder,
    requesterThreadId: input.requesterThreadId,
    search: {
      afterMs: Date.now() - RECENT_ACTIVITY_MS,
      includeArchived: false,
      limit: CANDIDATE_LIMIT,
      query,
      rootsOnly: false,
    },
  });
  const candidates = results.flatMap((result) => {
    const text = candidateText(result);
    return text ? [{ text, result }] : [];
  });
  if (candidates.length === 0) return { candidateCount: 0, results: [] };

  const { probabilities } = await input.decider.decideEach({
    ...RELATED_QUESTION,
    candidates: candidates.map(({ text }) => text),
    state: query,
  });
  const top = candidates
    .map(({ result }, index) => ({
      result,
      probability: probabilities[index]!,
    }))
    .filter(({ probability }) => probability >= MIN_RELATED_PROBABILITY)
    .sort((left, right) => right.probability - left.probability)
    .slice(0, MAX_RELATED)
    .map(({ result }) => result);
  return {
    candidateCount: candidates.length,
    maxScore: Math.max(...probabilities),
    results: top,
  };
}
