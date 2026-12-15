import { fuseRankedLists, type RankedEntry } from "./rank-fusion";

export type SearchLeg = "exact" | "fuzzy" | "lexical" | "prefix" | "vector";

const SEARCH_LEGS: readonly SearchLeg[] = [
  "exact",
  "lexical",
  "prefix",
  "fuzzy",
  "vector",
];

export interface SearchMatch<T> {
  item: T;
  ranks: Partial<Record<SearchLeg, number>>;
}

export function withDenseRanks<T>(
  values: T[],
  key: (value: T) => string | number,
): Array<{ rank: number; value: T }> {
  let previous: string | number | undefined;
  let rank = 0;
  return values.map((value, index) => {
    const current = key(value);
    if (index === 0 || current !== previous) {
      rank = index + 1;
      previous = current;
    }
    return { rank, value };
  });
}

export function scoredSearchMatches<T>(
  rows: readonly T[],
  scores: Partial<Record<SearchLeg, (row: T) => number | undefined>>,
): SearchMatch<T>[] {
  const matches: SearchMatch<T>[] = rows.map((item) => ({ item, ranks: {} }));
  for (const leg of SEARCH_LEGS) {
    const score = scores[leg];
    if (!score) continue;
    const scored = matches.flatMap((match) => {
      const value = score(match.item);
      return value === undefined ? [] : [{ match, value }];
    });
    scored.sort((left, right) => right.value - left.value);
    for (const { rank, value: entry } of withDenseRanks(
      scored,
      (row) => row.value,
    )) {
      entry.match.ranks[leg] = rank;
    }
  }
  return matches;
}

export function rankSearchMatches<T>(
  matches: readonly SearchMatch<T>[],
  options: {
    key: (item: T) => string | number;
    tiebreak?: (left: T, right: T) => number;
    weights?: Partial<Record<SearchLeg, number>>;
  },
): T[] {
  const lists = SEARCH_LEGS.map((leg) =>
    matches.flatMap((match): RankedEntry<T>[] => {
      const rank = match.ranks[leg];
      return rank === undefined ? [] : [{ item: match.item, rank }];
    }),
  );
  return fuseRankedLists(lists, {
    key: options.key,
    weights: SEARCH_LEGS.map((leg) => options.weights?.[leg] ?? 1),
    ...(options.tiebreak ? { tiebreak: options.tiebreak } : undefined),
  });
}
