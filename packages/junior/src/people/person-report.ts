import type { JuniorDatabase } from "@/db/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { notSpaceRoot } from "@/threads/sql/listed";
import {
  juniorThreadMetrics,
  juniorThreads,
  juniorDestinations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import {
  threadExecutionStatusSql,
  threadIsActiveSql,
} from "@/threads/sql/status";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import type { ThreadMetric } from "@/db/schema/thread-metrics";
import { microUsdSql } from "@/db/micro-usd";
import type {
  ActorActivityDayReport,
  ThreadStatsItem,
  ActorTotalsReport,
} from "./schema/person";
import {
  WINDOW_SEVEN_DAY_HOURS,
  fillUtcDays,
  fillUtcHours,
  sumUtcHoursIntoSixHours,
} from "@/api/reporting-window";

export const RECENT_LIMIT = 25;
export const ACTIVITY_DAYS = 365;

const metrics = juniorThreadMetrics;

export function metricSum(metric: ThreadMetric) {
  return sql`sum(${metrics.value}) FILTER (WHERE ${metrics.metric} = ${metric})`;
}

export const turnMetricColumns = {
  costMicroUsd: microUsdSql(metricSum("cost_micro_usd")),
};

export const turnRoot = alias(juniorThreads, "person_turn_root");

export const threadRootId = sql<string>`coalesce(
  ${juniorThreads.rootConversationId},
  ${juniorThreads.conversationId}
)`;

export function personRoots(db: JuniorDatabase, email?: string) {
  const verifiedIdentities = db
    .select({ id: juniorIdentities.id })
    .from(juniorIdentities)
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(verifiedActorWhere(email));
  const conversations = db
    .select({
      identityId: sql<string>`${metrics.actorIdentityId}`.as(
        "turn_identity_id",
      ),
      conversationId: sql<string>`${metrics.conversationId}`.as(
        "turn_conversation_id",
      ),
      firstAt: sql<Date>`min(${metrics.occurredAt})`.as("turn_first_at"),
      lastAt: sql<Date>`max(${metrics.occurredAt})`.as("turn_last_at"),
      durationMs: metricSum("duration_ms").as("turn_duration_ms"),
      tokens: metricSum("total_tokens").as("turn_tokens"),
    })
    .from(metrics)
    .where(
      and(
        inArray(metrics.actorIdentityId, verifiedIdentities),
        inArray(metrics.metric, ["duration_ms", "total_tokens"]),
      ),
    )
    .groupBy(metrics.actorIdentityId, metrics.conversationId)
    .as("person_conversation_turns");
  return db
    .select({
      userId: sql<string>`${juniorIdentities.userId}`.as("root_user_id"),
      rootConversationId: threadRootId.as("person_root_id"),
      firstAt: sql<Date>`min(${conversations.firstAt})`.as("root_first_at"),
      lastAt: sql<Date>`max(${conversations.lastAt})`.as("root_last_at"),
      durationMs: sql`sum(${conversations.durationMs})`.as("root_duration_ms"),
      tokens: sql`sum(${conversations.tokens})`.as("root_tokens"),
      slackUserId: sql<
        string | null
      >`max(CASE WHEN ${juniorIdentities.provider} = 'slack' THEN ${juniorIdentities.providerSubjectId} END)`.as(
        "root_slack_user_id",
      ),
      slackUserName: sql<
        string | null
      >`max(CASE WHEN ${juniorIdentities.provider} = 'slack' THEN ${juniorIdentities.handle} END)`.as(
        "root_slack_user_name",
      ),
    })
    .from(conversations)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, conversations.identityId),
    )
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.conversationId, conversations.conversationId),
    )
    .groupBy(juniorIdentities.userId, threadRootId)
    .as("person_roots");
}

export type PersonRoots = ReturnType<typeof personRoots>;

export function personRootJoin(roots: PersonRoots) {
  return eq(turnRoot.conversationId, roots.rootConversationId);
}

export function rootAggregateColumns(roots: PersonRoots) {
  return {
    active: sql<number>`(count(*) FILTER (WHERE ${threadIsActiveSql(turnRoot)}))::integer`,
    threads: sql<number>`count(*)::integer`,
    durationMs: sql<number>`COALESCE(sum(${roots.durationMs}), 0)::double precision`,
    failed: sql<number>`(count(*) FILTER (WHERE ${turnRoot.status} = 'failed'))::integer`,
    tokens: sql<number | null>`sum(${roots.tokens})::double precision`,
  };
}

function personActiveDays(db: JuniorDatabase) {
  const days = db
    .selectDistinct({
      day: sql`(${metrics.occurredAt} AT TIME ZONE 'UTC')::date`.as("turn_day"),
    })
    .from(metrics)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, metrics.actorIdentityId),
    )
    .where(
      and(
        eq(juniorIdentities.userId, juniorUsers.id),
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.emailVerified, true),
      ),
    )
    .as("person_turn_days");
  return sql<number>`(${db
    .select({ days: sql`count(*)` })
    .from(days)})::integer`;
}

export function personTotalColumns(db: JuniorDatabase, roots: PersonRoots) {
  return {
    ...rootAggregateColumns(roots),
    activeDays: personActiveDays(db),
    email: sql<string>`${juniorUsers.primaryEmailNormalized}`,
    firstSeenAt: sql`min(${roots.firstAt})`.mapWith(metrics.occurredAt),
    fullName: juniorUsers.displayName,
    lastSeenAt: sql`max(${roots.lastAt})`.mapWith(metrics.occurredAt),
    slackUserId: sql<string | null>`max(${roots.slackUserId})`,
    slackUserName: sql<string | null>`max(${roots.slackUserName})`,
  };
}

export function normalizeEmail(email: string | undefined): string | undefined {
  const normalized = email?.trim().toLowerCase();
  return normalized || undefined;
}

export function emptyTotals(): ActorTotalsReport {
  return {
    active: 0,
    activeDays: 0,
    threads: 0,
    durationMs: 0,
    failed: 0,
  };
}

export function emptyActivityDay(date: string): ActorActivityDayReport {
  return {
    active: 0,
    threads: 0,
    date,
    durationMs: 0,
    failed: 0,
  };
}

export function activityDays(
  days: Map<string, ActorActivityDayReport>,
  nowMs: number,
): ActorActivityDayReport[] {
  return fillUtcDays({
    count: ACTIVITY_DAYS,
    empty: emptyActivityDay,
    nowMs,
    rows: days,
  });
}

export function activityHours(
  hours: Map<string, ActorActivityDayReport>,
  nowMs: number,
): ActorActivityDayReport[] {
  return fillUtcHours({
    count: WINDOW_SEVEN_DAY_HOURS,
    empty: emptyActivityDay,
    nowMs,
    rows: hours,
  });
}

export function activitySixHours(
  hours:
    | Map<string, ActorActivityDayReport>
    | readonly ActorActivityDayReport[],
  nowMs: number,
): ActorActivityDayReport[] {
  const series =
    hours instanceof Map ? activityHours(hours, nowMs) : [...hours];
  return sumUtcHoursIntoSixHours({
    empty: emptyActivityDay,
    hours: series,
    nowMs,
  });
}

export function statsItems(map: Map<string, ThreadStatsItem>) {
  return [...map.values()].sort(
    (left, right) =>
      right.threads - left.threads ||
      right.durationMs - left.durationMs ||
      left.label.localeCompare(right.label),
  );
}

export function verifiedActorWhere(email?: string) {
  const normalizedEmail = normalizeEmail(email);
  return and(
    eq(juniorIdentities.kind, "user"),
    eq(juniorIdentities.emailVerified, true),
    sql`${juniorUsers.primaryEmailNormalized} IS NOT NULL`,
    normalizedEmail
      ? eq(juniorUsers.primaryEmailNormalized, normalizedEmail)
      : undefined,
  );
}

export async function recentActorRows(db: JuniorDatabase, email: string) {
  const lastTurns = db
    .select({
      conversationId: sql<string>`${metrics.conversationId}`.as(
        "turn_conversation_id",
      ),
      lastTurnAt: sql`max(${metrics.occurredAt})`.as("last_turn_at"),
    })
    .from(metrics)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, metrics.actorIdentityId),
    )
    .innerJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(and(verifiedActorWhere(email), eq(metrics.metric, "duration_ms")))
    .groupBy(metrics.conversationId)
    .as("person_last_turns");
  return db
    .select({
      channelName: juniorThreads.channelName,
      conversationId: juniorThreads.conversationId,
      createdAt: juniorThreads.createdAt,
      destinationId: juniorDestinations.id,
      durationMs: juniorThreads.durationMs,
      email: juniorUsers.primaryEmailNormalized,
      executionStatus: threadExecutionStatusSql(juniorThreads),
      executionUpdatedAt: juniorThreads.executionUpdatedAt,
      fullName: juniorUsers.displayName,
      kind: juniorThreads.kind,
      parentConversationId: juniorThreads.parentConversationId,
      archivedAt: juniorThreads.archivedAt,
      handle: sql<
        string | null
      >`CASE WHEN ${juniorIdentities.provider} = 'slack' THEN ${juniorIdentities.handle} END`,
      lastActivityAt: juniorThreads.lastActivityAt,
      providerSubjectId: sql<
        string | null
      >`CASE WHEN ${juniorIdentities.provider} = 'slack' THEN ${juniorIdentities.providerSubjectId} END`,
      source: juniorThreads.source,
      status: threadStatusColumn(juniorThreads),
      title: juniorThreads.title,
      updatedAt: juniorThreads.updatedAt,
      usage: juniorThreads.usage,
    })
    .from(lastTurns)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.conversationId, lastTurns.conversationId),
    )
    .leftJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreads.actorIdentityId),
    )
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .leftJoin(
      juniorDestinations,
      eq(juniorDestinations.id, juniorThreads.destinationId),
    )
    .where(notSpaceRoot())
    .orderBy(desc(lastTurns.lastTurnAt), asc(juniorThreads.conversationId))
    .limit(RECENT_LIMIT);
}
