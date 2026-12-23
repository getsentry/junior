import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import {
  automationEventCatalog,
  registeredEventTriggerProblems,
} from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { eventAutomationTriggerSchema } from "@/automations/events/types";
import type { Viewer } from "@/operations/viewer";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { AutomationListQuery } from "@/automations/schema";
import { alias, unionAll } from "drizzle-orm/pg-core";
import {
  juniorAutomationRuns,
  juniorAutomations,
  juniorDestinations,
} from "@/db/schema";

export function viewerAutomationCollection(
  app: Pick<BaseContext, "sql">,
  viewer: Viewer,
) {
  const db = app.sql.db();
  const slackAccounts = viewer.identities.filter(
    (identity) => identity.provider === "slack" && identity.providerTenantId,
  );
  const teamIds = slackAccounts.map((identity) => identity.providerTenantId!);
  const identityIds = viewer.identities.flatMap((identity) =>
    identity.id ? [identity.id] : [],
  );
  const automation = juniorAutomations;
  const destination = juniorDestinations;
  const isScheduled = eq(automation.kind, "scheduled");
  const owned = or(
    inArray(automation.creatorIdentityId, identityIds),
    ...slackAccounts.map((account) =>
      and(
        eq(automation.teamId, account.providerTenantId!),
        eq(automation.creatorSlackUserId, account.providerSubjectId),
      ),
    ),
  )!;
  const publicDestination = sql<boolean>`${destination.visibility} = 'public'`;
  const sharedToViewer = and(
    ne(automation.status, "completed"),
    or(
      and(inArray(automation.teamId, teamIds), publicDestination),
      viewer.location
        ? and(
            eq(automation.teamId, viewer.location.teamId),
            eq(destination.providerDestinationId, viewer.location.channelId),
          )
        : undefined,
    ),
  )!;
  const lastRun = juniorAutomationRuns;
  const lastRunNeedsAttention = sql<boolean>`coalesce(${lastRun.status} in ('failed', 'blocked'), false)`;
  const activityAtMs = sql<number>`coalesce(${lastRun.completedAtMs}, ${automation.createdAtMs})`;
  return db
    .select({
      kind: automation.kind,
      id: automation.id,
      title: automation.title,
      createdAtMs: automation.createdAtMs,
      lastRunId: automation.lastRunId,
      activityAtMs: activityAtMs.mapWith(Number).as("activity_at_ms"),
      state: sql<
        (typeof automation.$inferSelect)["status"]
      >`${automation.status}`.as("state"),
      lastRunNeedsAttention: lastRunNeedsAttention.as(
        "last_run_needs_attention",
      ),
      trigger: sql<unknown>`${automation.record}->'trigger'`.as("trigger"),
      owned: sql<boolean>`${owned}`.as("owned"),
      resource:
        sql<string>`case when ${isScheduled} then '' else concat_ws(' ', ${automation.identifier}, ${automation.record}->'trigger'->>'label', ${automation.namespace}) end`.as(
          "resource",
        ),
      creator:
        sql<string>`${automation.teamId} || ':' || ${automation.creatorSlackUserId}`.as(
          "creator",
        ),
      creatorLabel:
        sql<string>`coalesce(nullif(trim(${automation.record}->'createdBy'->>'fullName'), ''), nullif(trim(${automation.record}->'createdBy'->>'userName'), ''), ${automation.creatorSlackUserId})`.as(
          "creator_label",
        ),
      destination:
        sql<string>`${automation.teamId} || ':' || ${destination.providerDestinationId}`.as(
          "destination",
        ),
      destinationLabel:
        sql<string>`coalesce(nullif(${destination.displayName}, ''), ${destination.providerDestinationId})`.as(
          "destination_label",
        ),
      isPublic: publicDestination.as("is_public"),
      instruction: automation.instruction,
      skill: automation.skill,
      task: sql<unknown>`${automation.record}->'task'`.as("task"),
    })
    .from(automation)
    .innerJoin(destination, eq(destination.id, automation.destinationId))
    .leftJoin(lastRun, eq(lastRun.id, automation.lastRunId))
    .where(and(ne(automation.status, "deleted"), or(owned, sharedToViewer)))
    .as("accessible_automations");
}

function eventTriggerAvailable(
  catalog: ReturnType<typeof automationEventCatalog>,
  trigger: unknown,
): boolean {
  const parsed = eventAutomationTriggerSchema.safeParse(trigger);
  return (
    parsed.success &&
    registeredEventTriggerProblems(catalog, parsed.data).length === 0
  );
}

async function unavailableEventAutomationIds(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  collection: ReturnType<typeof viewerAutomationCollection>,
): Promise<string[]> {
  const catalog = automationEventCatalog(buildEventCatalog(app));
  const rows = await app.sql
    .db()
    .select({ id: collection.id, trigger: collection.trigger })
    .from(collection)
    .where(eq(collection.kind, "event"));
  return rows.flatMap((row) =>
    eventTriggerAvailable(catalog, row.trigger) ? [] : [row.id],
  );
}

async function attentionFilters(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  collection: ReturnType<typeof viewerAutomationCollection>,
) {
  const unavailableIds = await unavailableEventAutomationIds(app, collection);
  const unavailable =
    unavailableIds.length > 0
      ? inArray(collection.id, unavailableIds)
      : sql`false`;
  const attention = and(
    notInArray(collection.state, ["paused", "completed"]),
    or(
      eq(collection.state, "blocked"),
      unavailable,
      eq(collection.lastRunNeedsAttention, true),
    ),
  );
  return { attention, unavailable };
}

export type AutomationActivityPosition = { activityAtMs: number; id: string };

export type AutomationListSelection = {
  collection: ReturnType<typeof viewerAutomationCollection>;
  where: SQL | undefined;
};

export async function selectViewerAutomations(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  viewer: Viewer,
  input: AutomationListQuery,
): Promise<AutomationListSelection> {
  const collection = viewerAutomationCollection(app, viewer);
  const { attention, unavailable } =
    input.scope === "attention" || input.state === "unavailable"
      ? await attentionFilters(app, collection)
      : { attention: undefined, unavailable: undefined };
  const where = and(
    input.scope === "mine"
      ? eq(collection.owned, true)
      : input.scope === "public"
        ? eq(collection.isPublic, true)
        : input.scope === "attention"
          ? attention
          : undefined,
    input.type === "all" ? undefined : eq(collection.kind, input.type),
    input.state === "all"
      ? undefined
      : input.state === "unavailable"
        ? unavailable
        : eq(collection.state, input.state),
    input.creator ? eq(collection.creator, input.creator) : undefined,
    input.owner === "me" ? eq(collection.owned, true) : undefined,
    input.destination
      ? eq(collection.destination, input.destination)
      : undefined,
    input.skill ? eq(collection.skill, input.skill) : undefined,
    input.q
      ? sql`(strpos(lower(concat_ws(' ', ${collection.title}, ${collection.instruction}, ${collection.skill}, ${collection.resource})), ${input.q.toLowerCase()}) > 0 or strpos(${input.q.toLowerCase()}, lower(${collection.id})) > 0)`
      : undefined,
  );
  return { collection, where };
}

export async function readAutomationActivityPage(
  app: Pick<BaseContext, "sql">,
  { collection, where }: AutomationListSelection,
  pageSize: number,
  after?: AutomationActivityPosition,
) {
  const db = app.sql.db();
  const limit = pageSize + 1;
  const run = alias(juniorAutomationRuns, "page_run");
  const withRun = db
    .select({
      activityAtMs: sql<number>`${run.completedAtMs}`
        .mapWith(Number)
        .as("activity_at_ms"),
      id: collection.id,
      kind: collection.kind,
    })
    .from(run)
    .innerJoin(collection, eq(collection.lastRunId, run.id))
    .where(
      and(
        where,
        after
          ? and(
              lte(run.completedAtMs, after.activityAtMs),
              sql`(${run.completedAtMs}, ${collection.id}) < (${after.activityAtMs}, ${after.id})`,
            )
          : undefined,
      ),
    )
    .orderBy(desc(run.completedAtMs), desc(collection.id))
    .limit(limit);
  const withoutRun = db
    .select({
      activityAtMs: sql<number>`${collection.createdAtMs}`
        .mapWith(Number)
        .as("activity_at_ms"),
      id: collection.id,
      kind: collection.kind,
    })
    .from(collection)
    .where(
      and(
        where,
        isNull(collection.lastRunId),
        after
          ? sql`(${collection.createdAtMs}, ${collection.id}) < (${after.activityAtMs}, ${after.id})`
          : undefined,
      ),
    )
    .orderBy(desc(collection.createdAtMs), desc(collection.id))
    .limit(limit);
  const rows = await unionAll(withRun, withoutRun)
    .orderBy(desc(sql.identifier("activity_at_ms")), desc(sql.identifier("id")))
    .limit(limit);
  const pageRows = rows.slice(0, pageSize);
  const last = pageRows.at(-1);
  return {
    rows: pageRows,
    ...(rows.length > pageSize && last
      ? { next: { activityAtMs: last.activityAtMs, id: last.id } }
      : undefined),
  };
}

export async function readAutomationCollection(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  viewer: Viewer,
  input: AutomationListQuery,
) {
  const selection = await selectViewerAutomations(app, viewer, input);
  const { collection, where } = selection;
  const facets = await readAutomationFacets(app, selection);
  const page = Math.min(
    input.page,
    Math.max(1, Math.ceil(facets.total / input.pageSize)),
  );
  const order =
    input.sort === "oldest"
      ? asc(collection.createdAtMs)
      : input.sort === "title"
        ? asc(
            sql`lower(coalesce(nullif(trim(${collection.title}), ''), ${collection.instruction}, ${collection.skill}))`,
          )
        : input.sort === "activity"
          ? desc(collection.activityAtMs)
          : desc(collection.createdAtMs);
  const rows = await app.sql
    .db()
    .select({ id: collection.id, kind: collection.kind })
    .from(collection)
    .where(where)
    .orderBy(order, desc(collection.id))
    .limit(input.pageSize)
    .offset((page - 1) * input.pageSize);
  return { rows, page, pageSize: input.pageSize, ...facets };
}

export async function readAutomationFacets(
  app: Pick<BaseContext, "sql">,
  { collection, where }: AutomationListSelection,
) {
  const db = app.sql.db();
  const [totals, counts, creators, destinations] = await Promise.all([
    db.select({ total: count() }).from(collection).where(where),
    db
      .select({
        all: count(),
        mine: sql<number>`count(*) filter (where ${collection.owned})::int`,
        public: sql<number>`count(*) filter (where ${collection.isPublic})::int`,
        private: sql<number>`count(*) filter (where not ${collection.isPublic})::int`,
      })
      .from(collection),
    db
      .select({
        value: collection.creator,
        label: sql<string>`min(${collection.creatorLabel})`,
      })
      .from(collection)
      .groupBy(collection.creator)
      .orderBy(sql`min(${collection.creatorLabel})`, collection.creator),
    db
      .select({
        value: collection.destination,
        label: sql<string>`min(${collection.destinationLabel})`,
      })
      .from(collection)
      .groupBy(collection.destination)
      .orderBy(
        sql`min(${collection.destinationLabel})`,
        collection.destination,
      ),
  ]);
  return {
    total: totals[0]!.total,
    counts: counts[0]!,
    creators,
    destinations,
  };
}
