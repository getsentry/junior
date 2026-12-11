import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  threadIsActiveSql,
  type ThreadStatusColumns,
} from "@/threads/sql/status";
import { juniorThreads } from "@/db/schema";

interface ThreadAggregateSource extends ThreadStatusColumns {
  durationMs: AnyPgColumn;
  status: AnyPgColumn;
  usage: AnyPgColumn;
}

function usageTokenValue(
  source: ThreadAggregateSource,
  field: "cachedInputTokens" | "cacheCreationTokens" | "inputTokens",
) {
  return sql<number | null>`CASE
    WHEN ${source.usage}->>${field} IS NOT NULL
      THEN (${source.usage}->>${field})::double precision
    ELSE NULL
  END`;
}

function tokenValue(source: ThreadAggregateSource) {
  return sql<number | null>`
    CASE
      WHEN COALESCE(
        ${source.usage}->>'inputTokens',
        ${source.usage}->>'outputTokens',
        ${source.usage}->>'cachedInputTokens',
        ${source.usage}->>'cacheCreationTokens'
      ) IS NOT NULL
        THEN COALESCE((${source.usage}->>'inputTokens')::double precision, 0)
          + COALESCE((${source.usage}->>'outputTokens')::double precision, 0)
          + COALESCE((${source.usage}->>'cachedInputTokens')::double precision, 0)
          + COALESCE((${source.usage}->>'cacheCreationTokens')::double precision, 0)
      WHEN ${source.usage}->>'totalTokens' IS NOT NULL
        THEN (${source.usage}->>'totalTokens')::double precision
      ELSE NULL
    END
  `;
}

function costValue(source: ThreadAggregateSource) {
  return threadUsageCostExpr(source.usage);
}

/** Read one conversation row's usage cost as a SQL expression. */
export function threadUsageCostExpr(usage: AnyPgColumn) {
  return sql<number | null>`
    CASE
      WHEN ${usage}->'cost'->>'total' IS NOT NULL
        THEN (${usage}->'cost'->>'total')::double precision
      WHEN COALESCE(
        ${usage}->'cost'->>'input',
        ${usage}->'cost'->>'output',
        ${usage}->'cost'->>'cacheRead',
        ${usage}->'cost'->>'cacheWrite'
      ) IS NOT NULL
        THEN COALESCE((${usage}->'cost'->>'input')::double precision, 0)
          + COALESCE((${usage}->'cost'->>'output')::double precision, 0)
          + COALESCE((${usage}->'cost'->>'cacheRead')::double precision, 0)
          + COALESCE((${usage}->'cost'->>'cacheWrite')::double precision, 0)
      ELSE NULL
    END
  `;
}

/** Select complete conversation metrics inside the database instead of materializing source rows. */
export function threadAggregateColumns(sources?: {
  metrics: ThreadAggregateSource;
  roots: ThreadAggregateSource;
}) {
  const metrics = sources?.metrics ?? juniorThreads;
  const roots = sources?.roots ?? juniorThreads;
  const conversationCount = sources
    ? sql`COUNT(DISTINCT ${roots.conversationId})`
    : sql`COUNT(*)`;
  return {
    active: sql<number>`${conversationCount} FILTER (
      WHERE ${threadIsActiveSql(roots)}
    )::integer`,
    conversations: sql<number>`${conversationCount}::integer`,
    cachedInputTokens: sql<
      number | null
    >`SUM(${usageTokenValue(metrics, "cachedInputTokens")})::double precision`,
    cacheCreationTokens: sql<
      number | null
    >`SUM(${usageTokenValue(metrics, "cacheCreationTokens")})::double precision`,
    costUsd: sql<number | null>`SUM(${costValue(metrics)})::double precision`,
    durationMs: sql<number>`COALESCE(SUM(${metrics.durationMs}), 0)::double precision`,
    failed: sql<number>`${conversationCount} FILTER (
      WHERE ${roots.status} = 'failed'
    )::integer`,
    inputTokens: sql<
      number | null
    >`SUM(${usageTokenValue(metrics, "inputTokens")})::double precision`,
    tokens: sql<number | null>`SUM(${tokenValue(metrics)})::double precision`,
  };
}

/** Select the complete first/last activity range for a grouped conversation aggregate. */
export function threadRangeColumns() {
  return {
    firstSeenAt: sql`MIN(${juniorThreads.createdAt})`.mapWith(
      juniorThreads.createdAt,
    ),
    lastSeenAt: sql`MAX(${juniorThreads.lastActivityAt})`.mapWith(
      juniorThreads.lastActivityAt,
    ),
  };
}
