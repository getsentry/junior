import { sql, type SQL } from "drizzle-orm";
import type { TypedQuery } from "./typed-query";

export const SEARCH_RANK_WINDOW = 200;

export function prefixTsquery(query: TypedQuery): SQL {
  return sql`to_tsquery('simple', ${query.prefix})`;
}

export function prefixMatch(document: SQL, query: TypedQuery): SQL<boolean> {
  return sql<boolean>`(${document} @@ ${prefixTsquery(query)})`;
}

export function prefixRank(document: SQL, query: TypedQuery): SQL<number> {
  return sql<number>`ts_rank_cd(${document}, ${prefixTsquery(query)})`;
}

export function fuzzyMatch(text: SQL, query: TypedQuery): SQL<boolean> {
  return query.fuzzy
    ? sql<boolean>`(${query.fuzzy} <% ${text})`
    : sql<boolean>`false`;
}

export function fuzzyRank(text: SQL, query: TypedQuery): SQL<number> {
  return query.fuzzy
    ? sql<number>`word_similarity(${query.fuzzy}, ${text})`
    : sql<number>`0`;
}
