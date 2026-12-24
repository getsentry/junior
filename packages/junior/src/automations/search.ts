import type { BaseContext } from "@/base-context";
import { and, asc, desc, eq, inArray, ne, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { juniorAutomations } from "@/db/schema";
import {
  automationFuzzyTitle,
  automationSearchDocument,
} from "@/db/schema/automations";
import { rankSearchMatches, scoredSearchMatches } from "@/search/match-ranking";
import {
  fuzzyMatch,
  fuzzyRank,
  prefixMatch,
  prefixRank,
  SEARCH_RANK_WINDOW,
} from "@/search/text-match";
import type { TypedQuery } from "@/search/typed-query";
import { viewerAutomationCollection } from "./collection";
import { collectionRowTitle } from "@/threads/automation-title";
import type { Viewer } from "@/operations/viewer";

const EXACT_ID_WEIGHT = 4;

export type AutomationSearchMatch = {
  id: string;
  kind: "event" | "scheduled";
  status: "active" | "blocked" | "paused" | "completed";
  title: string;
};

export async function searchAutomationsForViewer(
  app: Pick<BaseContext, "sql">,
  viewer: Viewer,
  query: TypedQuery,
  limit: number,
): Promise<AutomationSearchMatch[]> {
  const db = app.sql.db();
  const collection = viewerAutomationCollection(app, viewer);
  const automation = alias(juniorAutomations, "search_automation");
  const candidates = db
    .select({
      activityAtMs: collection.activityAtMs,
      id: collection.id,
      kind: collection.kind,
      state: collection.state,
      task: collection.task,
      title: collection.title,
    })
    .from(collection)
    .innerJoin(automation, eq(automation.id, collection.id))
    .where(
      and(
        ne(automation.status, "deleted"),
        or(
          prefixMatch(automationSearchDocument(automation), query),
          fuzzyMatch(automationFuzzyTitle(automation), query),
          query.tokens.length > 0
            ? inArray(automation.id, query.tokens)
            : undefined,
        ),
      ),
    )
    .orderBy(desc(collection.activityAtMs), asc(collection.id))
    .limit(SEARCH_RANK_WINDOW)
    .as("automation_candidates");
  const ranked = alias(juniorAutomations, "ranked_automation");
  const document = automationSearchDocument(ranked);
  const title = automationFuzzyTitle(ranked);
  const rows = await db
    .select({
      activityAtMs: candidates.activityAtMs,
      fuzzy: fuzzyRank(title, query),
      fuzzyMatched: fuzzyMatch(title, query),
      id: candidates.id,
      kind: candidates.kind,
      lexical: prefixRank(document, query),
      lexicalMatched: prefixMatch(document, query),
      state: candidates.state,
      task: candidates.task,
      title: candidates.title,
    })
    .from(candidates)
    .innerJoin(ranked, eq(ranked.id, candidates.id));
  return rankSearchMatches(
    scoredSearchMatches(rows, {
      exact: (row) => (query.tokens.includes(row.id) ? 1 : undefined),
      fuzzy: (row) => (row.fuzzyMatched ? Number(row.fuzzy) : undefined),
      lexical: (row) => (row.lexicalMatched ? Number(row.lexical) : undefined),
    }),
    {
      key: (row) => row.id,
      tiebreak: (left, right) =>
        right.activityAtMs - left.activityAtMs ||
        left.id.localeCompare(right.id),
      weights: { exact: EXACT_ID_WEIGHT },
    },
  )
    .slice(0, limit)
    .flatMap((row) =>
      row.state === "deleted"
        ? []
        : [
            {
              id: row.id,
              kind: row.kind,
              status: row.state,
              title: collectionRowTitle(row),
            },
          ],
    );
}
