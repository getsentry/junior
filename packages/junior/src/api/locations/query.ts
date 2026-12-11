import type { AppContext } from "@/app/context-types";
import { threadExecutionStatusSql } from "@/threads/sql/status";
import type { User } from "@sentry/junior-plugin-api";
import { and, asc, desc, eq, gte, ne, sql } from "drizzle-orm";
import { topLevelThread } from "@/threads/sql/listed";
import { alias } from "drizzle-orm/pg-core";
import { readAutomationTitlesByThreadId } from "@/automations/execution-stats";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreads,
  juniorDestinations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import {
  activityDays,
  activityHours,
  activitySixHours,
  type DailyThreadActivity,
} from "../activity";
import {
  WINDOW_SEVEN_DAY_HOURS,
  fillUtcDays,
  fillUtcHours,
  sumUtcHoursIntoSixHours,
  trailingUtcDayWindow,
  trailingUtcHourWindow,
} from "../reporting-window";
import {
  threadAggregateColumns,
  threadRangeColumns,
} from "@/threads/aggregate";
import type { ActorIdentity } from "@/threads/schema/thread";
import { readThreadAccessFromSql } from "@/threads/access";
import { readFirstHumanMessageTexts } from "@/threads/first-message";
import { threadStatusColumn } from "@/threads/sql/stored-status";
import { summaryFromRow } from "@/threads/reporting";
import { readThreadTreeMetricsFromSql } from "@/threads/usage";
import type {
  LocationActorSummaryReport,
  LocationActivityDayReport,
  LocationDetailReport,
  LocationDirectoryReport,
  LocationSummaryReport,
} from "../schema/location";
import { isPublicThread } from "@/threads/sql/privacy";

const RECENT_LIMIT = 25;
const ACTIVITY_DAYS = 90;
/**
 * Location id for every public Conversation with a `local` destination. Each
 * such Conversation has its own destination row, so they report as one
 * Dashboard location instead of one row per Conversation.
 */
const DASHBOARD_LOCATION_ID = "dashboard";
const treeThread = alias(juniorThreads, "location_tree_conversation");
const treeAggregateColumns = threadAggregateColumns({
  metrics: treeThread,
  roots: juniorThreads,
});

type AggregateMetrics = Pick<
  LocationSummaryReport,
  "active" | "conversations" | "costUsd" | "durationMs" | "failed" | "tokens"
>;

type AggregateRow = {
  active: number;
  conversations: number;
  costUsd: number | null;
  durationMs: number;
  failed: number;
  tokens: number | null;
};

function emptyMetrics(): AggregateMetrics {
  return {
    active: 0,
    conversations: 0,
    durationMs: 0,
    failed: 0,
  };
}

function addMetrics(target: AggregateMetrics, row: AggregateRow): void {
  target.active += row.active;
  target.conversations += row.conversations;
  target.durationMs += row.durationMs;
  target.failed += row.failed;
  if (row.tokens !== null) {
    target.tokens = (target.tokens ?? 0) + row.tokens;
  }
  if (row.costUsd !== null) {
    target.costUsd =
      Math.round(((target.costUsd ?? 0) + row.costUsd) * 1e12) / 1e12;
  }
}

function publicLabel(input: {
  displayName: string | null;
  providerDestinationId: string;
}): string {
  const name = input.displayName?.trim().replace(/^#/, "");
  return name ? `#${name}` : `Public channel ${input.providerDestinationId}`;
}

function actorLabel(actor: ActorIdentity): string {
  return (
    actor.email?.trim() ||
    actor.fullName?.trim() ||
    actor.slackUserName?.trim() ||
    actor.slackUserId?.trim() ||
    "Unknown"
  );
}

function emptyActor(actor: ActorIdentity): LocationActorSummaryReport {
  return {
    ...emptyMetrics(),
    actor,
    label: actorLabel(actor),
  };
}

function topLevelWhere() {
  return topLevelThread();
}

function publicLocationWhere(locationId: string) {
  return and(
    topLevelWhere(),
    locationId === DASHBOARD_LOCATION_ID
      ? eq(juniorDestinations.provider, "local")
      : and(
          eq(juniorDestinations.id, locationId),
          ne(juniorDestinations.provider, "local"),
        ),
    isPublicThread(juniorThreads),
  );
}

function locationColumns() {
  return {
    destinationDisplayName: juniorDestinations.displayName,
    destinationId: juniorDestinations.id,
    destinationKind: juniorDestinations.kind,
    destinationProvider: juniorDestinations.provider,
    destinationProviderId: juniorDestinations.providerDestinationId,
    destinationVisibility: juniorDestinations.visibility,
    // A root keeps the visibility it was created with, even after its
    // Destination changes, so a public Location can hold private roots.
    rootVisibility: juniorThreads.visibility,
  };
}

function locationGroupBy() {
  return [
    juniorDestinations.displayName,
    juniorDestinations.id,
    juniorDestinations.kind,
    juniorDestinations.provider,
    juniorDestinations.providerDestinationId,
    juniorDestinations.visibility,
    juniorThreads.visibility,
  ] as const;
}

type LocationAggregateRow = AggregateRow & {
  destinationDisplayName: string | null;
  destinationId: string | null;
  destinationKind: (typeof juniorDestinations.$inferSelect)["kind"] | null;
  destinationProvider: string | null;
  destinationProviderId: string | null;
  destinationVisibility:
    | (typeof juniorDestinations.$inferSelect)["visibility"]
    | null;
  firstSeenAt: Date;
  rootVisibility: (typeof juniorThreads.$inferSelect)["visibility"];
  lastSeenAt: Date;
};

/**
 * Admit only public roots at complete persisted-public destinations as named
 * locations.
 */
function locationFromAggregate(
  row: LocationAggregateRow,
): LocationSummaryReport | undefined {
  if (
    row.rootVisibility !== "public" ||
    row.destinationVisibility !== "public" ||
    !row.destinationId ||
    !row.destinationProvider ||
    !row.destinationProviderId ||
    !row.destinationKind
  ) {
    return undefined;
  }
  const dashboard = row.destinationProvider === "local";
  const location: LocationSummaryReport = {
    ...emptyMetrics(),
    firstSeenAt: row.firstSeenAt.toISOString(),
    id: dashboard ? DASHBOARD_LOCATION_ID : row.destinationId,
    kind: row.destinationKind,
    label: dashboard
      ? "Dashboard"
      : publicLabel({
          displayName: row.destinationDisplayName,
          providerDestinationId: row.destinationProviderId,
        }),
    lastSeenAt: row.lastSeenAt.toISOString(),
    provider: row.destinationProvider,
    providerDestinationId: dashboard
      ? DASHBOARD_LOCATION_ID
      : row.destinationProviderId,
    visibility: "public",
  };
  addMetrics(location, row);
  return location;
}

/** Add one location, merging it into an earlier one with the same id. */
function mergeLocation(
  locations: Map<string, LocationSummaryReport>,
  location: LocationSummaryReport,
): void {
  const existing = locations.get(location.id);
  if (!existing) {
    locations.set(location.id, location);
    return;
  }
  addMetrics(existing, {
    ...location,
    costUsd: location.costUsd ?? null,
    tokens: location.tokens ?? null,
  });
  if (location.firstSeenAt < existing.firstSeenAt) {
    existing.firstSeenAt = location.firstSeenAt;
  }
  if (location.lastSeenAt > existing.lastSeenAt) {
    existing.lastSeenAt = location.lastSeenAt;
  }
}

async function directoryRows(db: JuniorDatabase) {
  return db
    .select({
      ...locationColumns(),
      ...treeAggregateColumns,
      ...threadRangeColumns(),
    })
    .from(juniorThreads)
    .innerJoin(
      treeThread,
      eq(treeThread.rootConversationId, juniorThreads.conversationId),
    )
    .leftJoin(
      juniorDestinations,
      eq(juniorDestinations.id, juniorThreads.destinationId),
    )
    .where(topLevelWhere())
    .groupBy(...locationGroupBy());
}

async function directoryActivityRows(
  db: JuniorDatabase,
  start: Date,
  hourStart: Date,
) {
  const day = sql<string>`TO_CHAR(
    ${juniorThreads.lastActivityAt} AT TIME ZONE 'UTC',
    'YYYY-MM-DD'
  )`;
  const hour = sql<string>`TO_CHAR(
    ${juniorThreads.lastActivityAt} AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24'
  )`;
  const select = {
    conversations: sql<number>`COUNT(*)::integer`,
    visibility: juniorThreads.visibility,
  };
  const [dayRows, hourRows] = await Promise.all([
    db
      .select({ ...select, date: day })
      .from(juniorThreads)
      .where(and(topLevelWhere(), gte(juniorThreads.lastActivityAt, start)))
      .groupBy(day, juniorThreads.visibility),
    db
      .select({ ...select, date: hour })
      .from(juniorThreads)
      .where(and(topLevelWhere(), gte(juniorThreads.lastActivityAt, hourStart)))
      .groupBy(hour, juniorThreads.visibility),
  ]);
  return { dayRows, hourRows };
}

function emptyLocationActivityDay(date: string): LocationActivityDayReport {
  return {
    date,
    privateConversations: 0,
    publicConversations: 0,
  };
}

function accumulateLocationActivity(
  rows: Array<{
    conversations: number;
    date: string;
    visibility: string | null;
  }>,
): Map<string, LocationActivityDayReport> {
  const days = new Map<string, LocationActivityDayReport>();
  for (const row of rows) {
    const day = days.get(row.date) ?? emptyLocationActivityDay(row.date);
    if (row.visibility === "public") {
      day.publicConversations += row.conversations;
    } else {
      day.privateConversations += row.conversations;
    }
    days.set(row.date, day);
  }
  return days;
}

function directoryActivityDays(
  rows: Array<{
    conversations: number;
    date: string;
    visibility: string | null;
  }>,
  nowMs: number,
): LocationActivityDayReport[] {
  return fillUtcDays({
    count: ACTIVITY_DAYS,
    empty: emptyLocationActivityDay,
    nowMs,
    rows: accumulateLocationActivity(rows),
  });
}

function directoryActivityHours(
  rows: Array<{
    conversations: number;
    date: string;
    visibility: string | null;
  }>,
  nowMs: number,
): LocationActivityDayReport[] {
  return fillUtcHours({
    count: WINDOW_SEVEN_DAY_HOURS,
    empty: emptyLocationActivityDay,
    nowMs,
    rows: accumulateLocationActivity(rows),
  });
}

function directoryActivitySixHours(
  rows: Array<{
    conversations: number;
    date: string;
    visibility: string | null;
  }>,
  nowMs: number,
): LocationActivityDayReport[] {
  // hourRows use hour keys; sum into 6-hour buckets for 7d charts.
  const hours = fillUtcHours({
    count: WINDOW_SEVEN_DAY_HOURS,
    empty: emptyLocationActivityDay,
    nowMs,
    rows: accumulateLocationActivity(rows),
  });
  return sumUtcHoursIntoSixHours({
    empty: emptyLocationActivityDay,
    hours,
    nowMs,
  });
}

/** Load public locations plus one complete privacy-safe aggregate for non-public activity. */
export async function readLocationDirectoryFromSql(
  db: JuniorDatabase,
): Promise<LocationDirectoryReport> {
  const nowMs = Date.now();
  const { end, start } = trailingUtcDayWindow(nowMs, ACTIVITY_DAYS);
  const hourWindow = trailingUtcHourWindow(nowMs, WINDOW_SEVEN_DAY_HOURS);
  const [rows, activity] = await Promise.all([
    directoryRows(db),
    directoryActivityRows(db, start, hourWindow.start),
  ]);
  const locations = new Map<string, LocationSummaryReport>();
  const privateActivity = {
    ...emptyMetrics(),
    label: "Private activity",
  };

  for (const row of rows) {
    const location = locationFromAggregate(row);
    if (location) mergeLocation(locations, location);
    else addMetrics(privateActivity, row);
  }

  return {
    activityDays: directoryActivityDays(activity.dayRows, nowMs),
    activityHours: directoryActivityHours(activity.hourRows, nowMs),
    activitySixHours: directoryActivitySixHours(activity.hourRows, nowMs),
    generatedAt: new Date(nowMs).toISOString(),
    locations: [...locations.values()].sort(
      (left, right) =>
        Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt) ||
        right.conversations - left.conversations ||
        left.label.localeCompare(right.label),
    ),
    privateActivity,
    source: "conversation_index",
    windowEnd: end.toISOString(),
    windowStart: start.toISOString(),
  };
}

async function recentLocationRows(db: JuniorDatabase, locationId: string) {
  return db
    .select({
      channelName: juniorThreads.channelName,
      conversationId: juniorThreads.conversationId,
      createdAt: juniorThreads.createdAt,
      destinationId: juniorDestinations.id,
      durationMs: juniorThreads.durationMs,
      email: sql<string | null>`COALESCE(
        ${juniorUsers.primaryEmailNormalized},
        ${juniorIdentities.email}
      )`,
      executionStatus: threadExecutionStatusSql(juniorThreads),
      executionUpdatedAt: juniorThreads.executionUpdatedAt,
      fullName: juniorUsers.displayName,
      kind: juniorThreads.kind,
      parentConversationId: juniorThreads.parentConversationId,
      archivedAt: juniorThreads.archivedAt,
      handle: juniorIdentities.handle,
      lastActivityAt: juniorThreads.lastActivityAt,
      providerSubjectId: sql<string | null>`CASE
        WHEN ${juniorIdentities.provider} = 'slack'
          THEN ${juniorIdentities.providerSubjectId}
        ELSE NULL
      END`,
      source: juniorThreads.source,
      status: threadStatusColumn(juniorThreads),
      title: juniorThreads.title,
      updatedAt: juniorThreads.updatedAt,
      usage: juniorThreads.usage,
    })
    .from(juniorThreads)
    .innerJoin(
      juniorDestinations,
      eq(juniorDestinations.id, juniorThreads.destinationId),
    )
    .leftJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreads.actorIdentityId),
    )
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(publicLocationWhere(locationId))
    .orderBy(
      desc(juniorThreads.lastActivityAt),
      asc(juniorThreads.conversationId),
    )
    .limit(RECENT_LIMIT);
}

/** Load one public location's complete activity while bounding only recent conversations. */
export async function readLocationDetailFromSql(
  app: Pick<AppContext, "sql">,
  db: JuniorDatabase,
  locationId: string,
  options: { viewer?: User } = {},
): Promise<LocationDetailReport | undefined> {
  const nowMs = Date.now();
  const { end, start } = trailingUtcDayWindow(nowMs, ACTIVITY_DAYS);
  const hourWindow = trailingUtcHourWindow(nowMs, WINDOW_SEVEN_DAY_HOURS);
  const where = publicLocationWhere(locationId);
  const activityDate = sql<string>`TO_CHAR(
    ${juniorThreads.lastActivityAt} AT TIME ZONE 'UTC',
    'YYYY-MM-DD'
  )`;
  const activityHour = sql<string>`TO_CHAR(
    ${juniorThreads.lastActivityAt} AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24'
  )`;

  const [locationRows, dayRows, hourRows, actorRows, recentRows] =
    await Promise.all([
      db
        .select({
          ...locationColumns(),
          ...treeAggregateColumns,
          ...threadRangeColumns(),
        })
        .from(juniorThreads)
        .innerJoin(
          treeThread,
          eq(treeThread.rootConversationId, juniorThreads.conversationId),
        )
        .innerJoin(
          juniorDestinations,
          eq(juniorDestinations.id, juniorThreads.destinationId),
        )
        .where(where)
        .groupBy(...locationGroupBy()),
      db
        .select({
          date: activityDate,
          ...treeAggregateColumns,
        })
        .from(juniorThreads)
        .innerJoin(
          treeThread,
          eq(treeThread.rootConversationId, juniorThreads.conversationId),
        )
        .innerJoin(
          juniorDestinations,
          eq(juniorDestinations.id, juniorThreads.destinationId),
        )
        .where(and(where, gte(juniorThreads.lastActivityAt, start)))
        .groupBy(activityDate),
      db
        .select({
          date: activityHour,
          ...treeAggregateColumns,
        })
        .from(juniorThreads)
        .innerJoin(
          treeThread,
          eq(treeThread.rootConversationId, juniorThreads.conversationId),
        )
        .innerJoin(
          juniorDestinations,
          eq(juniorDestinations.id, juniorThreads.destinationId),
        )
        .where(and(where, gte(juniorThreads.lastActivityAt, hourWindow.start)))
        .groupBy(activityHour),
      db
        .select({
          actorIdentityId: juniorThreads.actorIdentityId,
          email: juniorUsers.primaryEmailNormalized,
          fullName: juniorUsers.displayName,
          handle: juniorIdentities.handle,
          identityEmail: juniorIdentities.email,
          identityProvider: juniorIdentities.provider,
          providerSubjectId: juniorIdentities.providerSubjectId,
          ...treeAggregateColumns,
        })
        .from(juniorThreads)
        .innerJoin(
          treeThread,
          eq(treeThread.rootConversationId, juniorThreads.conversationId),
        )
        .innerJoin(
          juniorDestinations,
          eq(juniorDestinations.id, juniorThreads.destinationId),
        )
        .leftJoin(
          juniorIdentities,
          eq(juniorIdentities.id, juniorThreads.actorIdentityId),
        )
        .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
        .where(where)
        .groupBy(
          juniorThreads.actorIdentityId,
          juniorUsers.primaryEmailNormalized,
          juniorUsers.displayName,
          juniorIdentities.handle,
          juniorIdentities.email,
          juniorIdentities.provider,
          juniorIdentities.providerSubjectId,
        ),
      recentLocationRows(db, locationId),
    ]);

  const locations = new Map<string, LocationSummaryReport>();
  for (const row of locationRows) {
    const item = locationFromAggregate(row);
    if (item) mergeLocation(locations, item);
  }
  const location = locations.get(locationId);
  if (!location) return undefined;

  const days = new Map<string, DailyThreadActivity>();
  for (const row of dayRows) {
    days.set(row.date, {
      active: row.active,
      conversations: row.conversations,
      date: row.date,
      durationMs: row.durationMs,
      failed: row.failed,
      ...(row.tokens !== null ? { tokens: row.tokens } : undefined),
    });
  }
  const hours = new Map<string, DailyThreadActivity>();
  for (const row of hourRows) {
    hours.set(row.date, {
      active: row.active,
      conversations: row.conversations,
      date: row.date,
      durationMs: row.durationMs,
      failed: row.failed,
      ...(row.tokens !== null ? { tokens: row.tokens } : undefined),
    });
  }
  const actors: LocationActorSummaryReport[] = [];
  for (const row of actorRows) {
    if (!row.actorIdentityId) continue;
    const actor: ActorIdentity = {
      ...((row.email ?? row.identityEmail)
        ? { email: row.email ?? row.identityEmail ?? undefined }
        : undefined),
      ...(row.fullName ? { fullName: row.fullName } : undefined),
      ...(row.identityProvider === "slack" && row.providerSubjectId
        ? { slackUserId: row.providerSubjectId }
        : undefined),
      ...(row.handle ? { slackUserName: row.handle } : undefined),
    };
    if (!actor.email && !actor.slackUserId) continue;
    const item = emptyActor(actor);
    addMetrics(item, row);
    actors.push(item);
  }

  const activity = activityDays(days, nowMs, ACTIVITY_DAYS);
  const hourlyActivity = activityHours(hours, nowMs);
  const recentConversationIds = recentRows.map((row) => row.conversationId);
  const [
    accessByConversation,
    metricsByRoot,
    automationTitleByConversation,
    firstHumanMessageTextByConversation,
  ] = await Promise.all([
    readThreadAccessFromSql(db, recentConversationIds, options.viewer),
    readThreadTreeMetricsFromSql(db, recentConversationIds),
    readAutomationTitlesByThreadId(app, recentRows),
    readFirstHumanMessageTexts(db, recentRows),
  ]);
  return {
    ...location,
    activityDays: activity,
    activityHours: hourlyActivity,
    activitySixHours: activitySixHours(hourlyActivity, nowMs),
    actors: actors.sort(
      (left, right) =>
        right.conversations - left.conversations ||
        left.label.localeCompare(right.label),
    ),
    generatedAt: new Date(nowMs).toISOString(),
    recentConversations: recentRows.map((row) =>
      summaryFromRow(row, {
        access: accessByConversation.get(row.conversationId),
        automationTitle: automationTitleByConversation.get(row.conversationId),
        firstHumanMessageText: firstHumanMessageTextByConversation.get(
          row.conversationId,
        ),
        metrics: metricsByRoot.get(row.conversationId),
      }),
    ),
    source: "conversation_index",
    windowEnd: end.toISOString(),
    windowStart: activity[0]
      ? `${activity[0].date}T00:00:00.000Z`
      : end.toISOString(),
  };
}
