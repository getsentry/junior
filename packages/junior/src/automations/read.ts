import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import type { SlackDestination, User } from "@sentry/junior-plugin-api";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { ThreadSourceTask } from "@/threads/schema/thread";
import type {
  AutomationExecutionList,
  AutomationExecutionStatusDay,
  AutomationList,
  AutomationListPage,
  AutomationListItem,
  AutomationListQuery,
  AutomationVersionList,
  AutomationRunList,
  AutomationSummary,
} from "@/automations/schema";
import { automationListQuerySchema } from "@/automations/schema";
import {
  readAutomationActivityPage,
  readAutomationCollection,
  readAutomationFacets,
  selectViewerAutomations,
  viewerAutomationCollection,
  type AutomationActivityPosition,
} from "./collection";
import { sumUtcHoursIntoSixHours } from "@/reporting/window";
import { readThreadAutomationRun } from "@/threads/automation-run";
import { fallbackShortTitle } from "@/threads/short-title";
import {
  automationTaskDescription,
  automationTaskSchema,
} from "@/db/automation-task";
import {
  emptyAutomationRunWindows,
  readAutomationExecutions,
  readAutomationExecutionStatusDays,
  readAutomationExecutionStatusHours,
  readAutomationExecutionSummaries,
  readAutomationRowStats,
  readAutomationRuns,
  type AutomationExecutionSummary,
  type AutomationRowStats,
  type AutomationRunRecord,
} from "@/automations/execution-stats";
import { isAutomationCreator } from "@/automations/creator";
import type { Viewer } from "@/operations/viewer";
import {
  identityAvatarUrl,
  readUserAvatarUrls,
} from "@/chat/identities/avatar";
import {
  getDispatchIdForThread,
  getDispatchInputMessageId,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import {
  automationDefinition,
  listAutomationVersions,
  sameDefinitionValue,
} from "@/automations/versions";
import {
  listDeletedEventAutomationsCreatedBy,
  parseEventAutomationRow,
  type StoredEventAutomation,
} from "@/automations/events/store";
import { describeEventAutomationTrigger } from "@/automations/events/tool-support";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { parseScheduledAutomationRow } from "@/automations/schedules/tasks";
import type { ScheduledAutomation } from "@/db/scheduled-automation";
import {
  juniorAutomations,
  juniorDestinations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import { effectiveTaskOutcomes } from "@/chat/task-outcomes";

const TASK_EXECUTION_LIST_LIMIT = 100;
const AUTOMATION_VERSION_LIST_LIMIT = 100;

export type TaskCandidate =
  | {
      kind: "event";
      ownedByViewer: boolean;
      task: StoredEventAutomation;
    }
  | {
      kind: "scheduled";
      ownedByViewer: boolean;
      task: ScheduledAutomation;
    };

function creatorLabel(creator: {
  fullName?: string | undefined;
  slackUserId: string;
  userName?: string | undefined;
}): string {
  return (
    creator.fullName?.trim() ||
    (creator.userName?.trim() ? `@${creator.userName.trim()}` : "") ||
    creator.slackUserId
  );
}

function creatorKey(teamId: string, slackUserId: string): string {
  return `${teamId}:${slackUserId}`;
}

type CreatorProfile = { email?: string; avatarUrl?: string };

async function creatorProfiles(
  app: Pick<BaseContext, "sql">,
  candidates: TaskCandidate[],
): Promise<Map<string, CreatorProfile>> {
  const selectors = new Map(
    candidates.map(({ task }) => {
      const teamId = task.destination.teamId;
      const slackUserId = task.createdBy.slackUserId;
      return [
        creatorKey(teamId, slackUserId),
        { slackUserId, teamId },
      ] as const;
    }),
  );
  if (selectors.size === 0) return new Map();
  const rows = await app.sql
    .db()
    .select({
      avatarUrl: juniorIdentities.avatarUrl,
      email: juniorUsers.primaryEmailNormalized,
      emailVerified: juniorIdentities.emailVerified,
      identityId: juniorIdentities.id,
      slackUserId: juniorIdentities.providerSubjectId,
      teamId: juniorIdentities.providerTenantId,
      userId: juniorIdentities.userId,
    })
    .from(juniorIdentities)
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(
      and(
        eq(juniorIdentities.kind, "user"),
        eq(juniorIdentities.provider, "slack"),
        or(
          ...[...selectors.values()].map((selector) =>
            and(
              eq(juniorIdentities.providerTenantId, selector.teamId),
              eq(juniorIdentities.providerSubjectId, selector.slackUserId),
            ),
          ),
        ),
      ),
    );
  const userAvatarUrls = await readUserAvatarUrls(
    app.sql.db(),
    rows.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  return new Map(
    rows.map((row) => [
      creatorKey(row.teamId, row.slackUserId),
      {
        email: row.emailVerified ? (row.email ?? undefined) : undefined,
        avatarUrl: identityAvatarUrl(row, userAvatarUrls),
      },
    ]),
  );
}

function destinationKey(destination: SlackDestination): string {
  return `${destination.teamId}:${destination.channelId}`;
}

type DestinationDetails = {
  label: string;
  visibility: "private" | "public";
};

function displayText(value: string, fallback: string): string {
  return value.trim() || fallback;
}

function taskDisplayTitle(
  title: string | undefined,
  instruction: string,
  fallback: string,
): string {
  const stored = title?.trim();
  if (stored) return stored;
  return fallbackShortTitle(instruction, fallback);
}

export function collectionRowTitle(row: {
  kind: "event" | "scheduled";
  task: unknown;
  title: string | null;
}): string {
  return taskDisplayTitle(
    row.title ?? undefined,
    automationTaskDescription(automationTaskSchema.parse(row.task)),
    `Untitled ${row.kind} automation`,
  );
}

async function destinationDetails(
  app: Pick<BaseContext, "sql">,
  destinations: SlackDestination[],
): Promise<Map<string, DestinationDetails>> {
  const selectors = new Map(
    destinations.map((destination) => [
      destinationKey(destination),
      destination,
    ]),
  );
  if (selectors.size === 0) return new Map();
  const rows = await app.sql
    .db()
    .select({
      displayName: juniorDestinations.displayName,
      kind: juniorDestinations.kind,
      providerDestinationId: juniorDestinations.providerDestinationId,
      providerTenantId: juniorDestinations.providerTenantId,
      visibility: juniorDestinations.visibility,
    })
    .from(juniorDestinations)
    .where(
      or(
        ...[...selectors.values()].map((destination) =>
          and(
            eq(juniorDestinations.provider, "slack"),
            eq(juniorDestinations.providerTenantId, destination.teamId),
            eq(juniorDestinations.providerDestinationId, destination.channelId),
          ),
        ),
      ),
    );
  return new Map(
    rows.map((row) => {
      const name = row.displayName?.trim();
      const label = name
        ? row.kind === "channel"
          ? `#${name.replace(/^#/, "")}`
          : name
        : row.kind === "dm"
          ? "Direct message"
          : row.kind === "group"
            ? "Group message"
            : `Channel ${row.providerDestinationId}`;
      return [
        `${row.providerTenantId}:${row.providerDestinationId}`,
        {
          label,
          visibility: row.visibility === "public" ? "public" : "private",
        },
      ];
    }),
  );
}

function rowStatsFields(stats: AutomationRowStats | undefined) {
  return {
    lastRunStatus: stats?.lastRunStatus,
    ...(stats?.lastThreadId ? { lastThreadId: stats.lastThreadId } : undefined),
    ...(stats?.lastExecutedAtMs
      ? { lastRunAt: new Date(stats.lastExecutedAtMs).toISOString() }
      : undefined),
    recentRuns: stats?.recentRuns ?? [],
  };
}

function totalFields(stats: AutomationExecutionSummary | undefined) {
  return {
    costUsd: stats?.costUsd ?? emptyAutomationRunWindows(),
    runs: stats?.runs ?? emptyAutomationRunWindows(),
    totalCostUsd: stats?.totalCostUsd ?? 0,
    totalRuns: stats?.totalRuns ?? 0,
  };
}

function scheduledAutomationListItem(
  task: ScheduledAutomation,
  ownedByViewer: boolean,
  destination: DestinationDetails,
  stats: AutomationRowStats | undefined,
  creator: CreatorProfile | undefined,
): AutomationListItem {
  if (task.status === "deleted") {
    throw new Error(
      "Deleted scheduled automations cannot enter the Automations view",
    );
  }
  const nextRunAtMs =
    task.status === "active"
      ? (task.runNowAtMs ?? task.nextRunAtMs)
      : undefined;
  const description = displayText(
    automationTaskDescription(task.task),
    "Untitled scheduled automation",
  );
  return {
    createdAt: new Date(task.createdAtMs).toISOString(),
    createdBy: creatorLabel(task.createdBy),
    createdByEmail: creator?.email,
    createdByAvatarUrl: creator?.avatarUrl,
    destination: {
      channelId: task.destination.channelId,
      label: destination.label,
      teamId: task.destination.teamId,
      visibility: destination.visibility,
    },
    id: task.id,
    task: task.task,
    kind: "scheduled",
    ...rowStatsFields(stats),
    ...(nextRunAtMs !== undefined
      ? { nextRunAt: new Date(nextRunAtMs).toISOString() }
      : undefined),
    ownedByViewer,
    schedule: displayText(task.schedule.description, "Schedule unavailable"),
    status: task.status,
    statusReason: task.statusReason,
    timezone: task.schedule.timezone,
    credentialMode: task.credentialMode,
    outcomes: effectiveTaskOutcomes(task.outcomes, task.destination),
    title: taskDisplayTitle(
      task.title,
      description,
      "Untitled scheduled automation",
    ),
  };
}

function eventAutomationListItem(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  task: StoredEventAutomation,
  ownedByViewer: boolean,
  destination: DestinationDetails,
  stats: AutomationRowStats | undefined,
  creator: CreatorProfile | undefined,
): AutomationListItem {
  if (task.status === "deleted") {
    throw new Error(
      "Deleted event automations cannot enter the Automations view",
    );
  }
  const description = automationTaskDescription(task.task);
  const catalog = buildEventCatalog(app);
  return {
    createdAt: new Date(task.createdAtMs).toISOString(),
    createdBy: creatorLabel(task.createdBy),
    createdByEmail: creator?.email,
    createdByAvatarUrl: creator?.avatarUrl,
    destination: {
      channelId: task.destination.channelId,
      label: destination.label,
      teamId: task.destination.teamId,
      visibility: destination.visibility,
    },
    id: task.id,
    task: task.task,
    kind: "event",
    ...rowStatsFields(stats),
    ownedByViewer,
    resource: task.trigger.identifier
      ? `${task.trigger.label} · ${task.trigger.identifier}`
      : task.trigger.label,
    source: task.trigger.namespace,
    credentialMode: task.credentialMode,
    outcomes: effectiveTaskOutcomes(task.outcomes, task.destination),
    title: taskDisplayTitle(
      task.title,
      description,
      "Untitled event automation",
    ),
    status: task.status,
    statusReason: task.statusReason,
    trigger: describeEventAutomationTrigger(task.trigger, catalog),
  };
}

function automationListItem(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  candidate: TaskCandidate,
  destinations: Map<string, DestinationDetails>,
  creators: Map<string, CreatorProfile>,
  stats: AutomationRowStats | undefined,
): AutomationListItem {
  const destination = destinations.get(
    destinationKey(candidate.task.destination),
  ) ?? {
    label: `Channel ${candidate.task.destination.channelId}`,
    visibility: "private" as const,
  };
  const creator = creators.get(
    creatorKey(
      candidate.task.destination.teamId,
      candidate.task.createdBy.slackUserId,
    ),
  );
  return candidate.kind === "scheduled"
    ? scheduledAutomationListItem(
        candidate.task,
        candidate.ownedByViewer,
        destination,
        stats,
        creator,
      )
    : eventAutomationListItem(
        app,
        candidate.task,
        candidate.ownedByViewer,
        destination,
        stats,
        creator,
      );
}

function viewerTeamIds(viewer: Viewer): string[] {
  return [
    ...new Set(
      viewer.identities
        .filter((identity) => identity.provider === "slack")
        .map((identity) => identity.providerTenantId)
        .filter((teamId): teamId is string => Boolean(teamId)),
    ),
  ];
}

function deliversToViewerLocation(
  viewer: Viewer,
  task: { destination: { teamId: string; channelId: string } },
): boolean {
  return (
    viewer.location?.teamId === task.destination.teamId &&
    viewer.location.channelId === task.destination.channelId
  );
}

export async function resolveViewerTaskCandidate(
  app: Pick<BaseContext, "sql">,
  viewer: Viewer,
  id: string,
): Promise<TaskCandidate | undefined> {
  const [row] = await app.sql
    .db()
    .select()
    .from(juniorAutomations)
    .where(eq(juniorAutomations.id, id))
    .limit(1);
  if (!row) return undefined;
  let candidate: TaskCandidate;
  if (row.kind === "scheduled") {
    const task = parseScheduledAutomationRow(row);
    if (!task) return undefined;
    candidate = {
      kind: "scheduled",
      ownedByViewer: isAutomationCreator(viewer, task),
      task,
    };
  } else {
    const task = parseEventAutomationRow(row);
    candidate = {
      kind: "event",
      ownedByViewer: isAutomationCreator(viewer, task),
      task,
    };
  }
  const { task } = candidate;
  if (task.status === "deleted") return undefined;
  if (candidate.ownedByViewer) return candidate;
  if (deliversToViewerLocation(viewer, task)) return candidate;
  const destinations = await destinationDetails(app, [task.destination]);
  const destination = destinations.get(destinationKey(task.destination));
  const publicToViewer =
    viewerTeamIds(viewer).includes(task.destination.teamId) &&
    destination?.visibility === "public";
  return publicToViewer ? candidate : undefined;
}

export async function readViewerAutomationSummary(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  user: User,
  id: string,
): Promise<AutomationSummary | undefined> {
  const candidate = await resolveViewerTaskCandidate(app, user, id);
  if (!candidate) return undefined;
  return automationSummaryForCandidate(app, candidate);
}

async function automationSummaryForCandidate(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  candidate: TaskCandidate,
): Promise<AutomationSummary> {
  const [destinations, creators, stats] = await Promise.all([
    destinationDetails(app, [candidate.task.destination]),
    creatorProfiles(app, [candidate]),
    readAutomationExecutionSummaries(app, [candidate.task.id]),
  ]);
  const summary = stats.get(candidate.task.id);
  return {
    ...automationListItem(app, candidate, destinations, creators, summary),
    ...totalFields(summary),
  };
}

function emptyAutomationExecutionStatusDay(
  date: string,
): AutomationExecutionStatusDay {
  return { blocked: 0, completed: 0, costUsd: 0, date, failed: 0 };
}

function automationExecutionStatusSixHours(
  hours: readonly AutomationExecutionStatusDay[],
  nowMs = Date.now(),
): AutomationExecutionStatusDay[] {
  return sumUtcHoursIntoSixHours({
    empty: emptyAutomationExecutionStatusDay,
    hours,
    nowMs,
  });
}

export async function readTaskCandidates(
  app: Pick<BaseContext, "sql">,
  viewer: Viewer,
  ids: readonly string[],
): Promise<TaskCandidate[]> {
  const stored = ids.length
    ? await app.sql
        .db()
        .select()
        .from(juniorAutomations)
        .where(inArray(juniorAutomations.id, [...ids]))
    : [];
  const candidates = new Map<string, TaskCandidate>();
  for (const row of stored) {
    if (row.kind === "scheduled") {
      const task = parseScheduledAutomationRow(row);
      if (task && task.status !== "deleted")
        candidates.set(task.id, {
          kind: "scheduled",
          task,
          ownedByViewer: isAutomationCreator(viewer, task),
        });
      continue;
    }
    const task = parseEventAutomationRow(row);
    if (task.status !== "deleted")
      candidates.set(task.id, {
        kind: "event",
        task,
        ownedByViewer: isAutomationCreator(viewer, task),
      });
  }
  return ids.flatMap((id) => {
    const candidate = candidates.get(id);
    return candidate ? [candidate] : [];
  });
}

type ViewerAutomationPage<List> = Omit<List, "nextCursor"> & {
  next?: AutomationActivityPosition;
};

export function readViewerAutomations(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  viewer: Viewer,
  input?: AutomationListQuery,
): Promise<ViewerAutomationPage<AutomationList>>;
export function readViewerAutomations(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  viewer: Viewer,
  input: AutomationListQuery,
  after: AutomationActivityPosition | undefined,
): Promise<ViewerAutomationPage<AutomationListPage>>;
export async function readViewerAutomations(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  viewer: Viewer,
  // oxlint-disable-next-line junior/no-response-schema-parse -- Query input: an empty query takes the schema defaults.
  input: AutomationListQuery = automationListQuerySchema.parse({}),
  after?: AutomationActivityPosition,
): Promise<ViewerAutomationPage<AutomationListPage>> {
  if (input.sort !== "activity") {
    const { rows, ...page } = await readAutomationCollection(
      app,
      viewer,
      input,
    );
    return {
      automations: await readAutomationListItems(
        app,
        viewer,
        rows.map((row) => row.id),
      ),
      ...page,
    };
  }
  const selection = await selectViewerAutomations(app, viewer, input);
  const [facets, { automations, next }] = await Promise.all([
    after ? undefined : readAutomationFacets(app, selection),
    readAutomationActivityPage(app, selection, input.pageSize, after).then(
      async ({ rows, next }) => ({
        automations: await readAutomationListItems(
          app,
          viewer,
          rows.map((row) => row.id),
        ),
        next,
      }),
    ),
  ]);
  return {
    automations,
    page: 1,
    pageSize: input.pageSize,
    ...facets,
    ...(next ? { next } : undefined),
  };
}

async function readAutomationListItems(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  viewer: Viewer,
  ids: string[],
): Promise<AutomationListItem[]> {
  const [{ selected, destinations, creators }, stats] = await Promise.all([
    readTaskCandidates(app, viewer, ids).then(async (selected) => {
      const [destinations, creators] = await Promise.all([
        destinationDetails(
          app,
          selected.map(({ task }) => task.destination),
        ),
        creatorProfiles(app, selected),
      ]);
      return { selected, destinations, creators };
    }),
    readAutomationRowStats(app, ids),
  ]);
  return selected
    .filter(
      (candidate) =>
        candidate.ownedByViewer ||
        deliversToViewerLocation(viewer, candidate.task) ||
        destinations.get(destinationKey(candidate.task.destination))
          ?.visibility === "public",
    )
    .map((candidate) =>
      automationListItem(
        app,
        candidate,
        destinations,
        creators,
        stats.get(candidate.task.id),
      ),
    );
}

async function readDeletedOwnedScheduledAutomations(
  app: Pick<BaseContext, "sql">,
  user: User,
): Promise<ScheduledAutomation[]> {
  const identityIds = user.identities.map((identity) => identity.id);
  if (identityIds.length === 0) return [];
  const rows = await app.sql
    .db()
    .select()
    .from(juniorAutomations)
    .where(
      and(
        eq(juniorAutomations.kind, "scheduled"),
        eq(juniorAutomations.status, "deleted"),
        inArray(juniorAutomations.creatorIdentityId, identityIds),
      ),
    )
    .orderBy(desc(juniorAutomations.createdAtMs), desc(juniorAutomations.id))
    .limit(TASK_EXECUTION_LIST_LIMIT);
  return rows
    .map(parseScheduledAutomationRow)
    .filter((task): task is ScheduledAutomation => task?.status === "deleted");
}

async function readDeletedOwnedEventAutomations(
  app: Pick<BaseContext, "sql">,
  user: User,
): Promise<StoredEventAutomation[]> {
  return await listDeletedEventAutomationsCreatedBy(
    app.sql.db(),
    user,
    TASK_EXECUTION_LIST_LIMIT,
  );
}

function automationTitleForRun(
  run: AutomationRunRecord,
  automationTitles: Map<string, string>,
): string {
  return (
    automationTitles.get(`${run.kind}:${run.automationId}`) ??
    run.title?.trim() ??
    "Untitled task"
  );
}

function addDeletedAutomationRun(
  args: {
    kind: "scheduled" | "event";
    automationId: string;
    title: string;
  },
  automationTitles: Map<string, string>,
  automations: Array<{ kind: "scheduled" | "event"; automationId: string }>,
): void {
  const key = `${args.kind}:${args.automationId}`;
  if (automationTitles.has(key)) return;
  automationTitles.set(key, args.title);
  automations.push({ kind: args.kind, automationId: args.automationId });
}

export async function readViewerAutomationRuns(
  app: Pick<BaseContext, "sql">,
  user: User,
): Promise<AutomationRunList> {
  const [taskList, deletedScheduled, deletedEvent] = await Promise.all([
    app.sql.db().select().from(viewerAutomationCollection(app, user)),
    readDeletedOwnedScheduledAutomations(app, user),
    readDeletedOwnedEventAutomations(app, user),
  ]);
  const automationTitles = new Map<string, string>();
  const automations: Array<{
    kind: "scheduled" | "event";
    automationId: string;
  }> = [];
  for (const task of taskList) {
    automationTitles.set(`${task.kind}:${task.id}`, collectionRowTitle(task));
    automations.push({ kind: task.kind, automationId: task.id });
  }
  for (const task of deletedScheduled) {
    const instruction = displayText(
      automationTaskDescription(task.task),
      "Untitled scheduled automation",
    );
    addDeletedAutomationRun(
      {
        kind: "scheduled",
        automationId: task.id,
        title: taskDisplayTitle(
          task.title,
          instruction,
          "Untitled scheduled automation",
        ),
      },
      automationTitles,
      automations,
    );
  }
  for (const task of deletedEvent) {
    const instruction = displayText(
      automationTaskDescription(task.task),
      "Untitled event automation",
    );
    addDeletedAutomationRun(
      {
        kind: "event",
        automationId: task.id,
        title: taskDisplayTitle(
          task.title,
          instruction,
          "Untitled event automation",
        ),
      },
      automationTitles,
      automations,
    );
  }
  const runs = await readAutomationRuns(app, {
    automationIds: automations.map((automation) => automation.automationId),
    limit: TASK_EXECUTION_LIST_LIMIT + 1,
  });
  return {
    runs: runs.slice(0, TASK_EXECUTION_LIST_LIMIT).map((run) => ({
      ...run,
      automationTitle: automationTitleForRun(run, automationTitles),
    })),
    truncated: runs.length > TASK_EXECUTION_LIST_LIMIT,
  };
}

export class ViewerTaskNotFoundError extends Error {
  constructor() {
    super("Task was not found.");
    this.name = "ViewerTaskNotFoundError";
  }
}

export async function readViewerAutomationExecutions(
  app: Pick<BaseContext, "sql">,
  user: User,
  id: string,
): Promise<AutomationExecutionList> {
  const candidate = await resolveViewerTaskCandidate(app, user, id);
  if (!candidate) throw new ViewerTaskNotFoundError();
  const [executions, executionDays, executionHours] = await Promise.all([
    readAutomationExecutions(app, {
      automationId: id,
      limit: TASK_EXECUTION_LIST_LIMIT + 1,
    }),
    readAutomationExecutionStatusDays(app, { automationId: id }),
    readAutomationExecutionStatusHours(app, { automationId: id }),
  ]);
  return {
    executionDays,
    executionHours,
    executionSixHours: automationExecutionStatusSixHours(executionHours),
    executions: executions.slice(0, TASK_EXECUTION_LIST_LIMIT),
    truncated: executions.length > TASK_EXECUTION_LIST_LIMIT,
  };
}

export async function readViewerAutomationVersions(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  user: Viewer,
  id: string,
): Promise<AutomationVersionList> {
  const candidate = await resolveViewerTaskCandidate(app, user, id);
  if (!candidate) throw new ViewerTaskNotFoundError();
  const versions = await listAutomationVersions(
    app.sql.db(),
    id,
    AUTOMATION_VERSION_LIST_LIMIT + 1,
  );
  const current = automationDefinition(candidate.task);
  const listed = versions.slice(0, AUTOMATION_VERSION_LIST_LIMIT);
  const catalog = buildEventCatalog(app);
  return {
    versions: listed.map((version) =>
      version.kind === "event"
        ? {
            ...version,
            trigger: describeEventAutomationTrigger(
              version.definition.trigger,
              catalog,
            ),
          }
        : version,
    ),
    activeVersion:
      listed.find(({ definition }) => sameDefinitionValue(definition, current))
        ?.version ?? null,
    truncated: versions.length > AUTOMATION_VERSION_LIST_LIMIT,
  };
}

function eventActionLabel(eventName: string): string {
  const [, ...action] = eventName.split(".");
  return (action.length > 0 ? action : [eventName])
    .join(" ")
    .replaceAll("_", " ");
}

async function readRunCredential(
  app: Pick<BaseContext, "state">,
  dispatchId: string | undefined,
  creator: {
    fullName?: string | undefined;
    slackUserId: string;
    userName?: string | undefined;
  },
): Promise<Pick<ThreadSourceTask, "credentialMode" | "credentialUser">> {
  if (!dispatchId) return {};
  const dispatch = await getDispatchRecord(app, dispatchId);
  if (!dispatch) return {};
  const subject = dispatch.credentialSubject;
  if (!subject) return { credentialMode: "system" };
  return {
    credentialMode: "creator",
    credentialUser:
      subject.userId === creator.slackUserId
        ? creatorLabel(creator)
        : subject.userId,
  };
}

export async function readThreadSourceTask(
  app: Pick<BaseContext, "sql" | "state">,
  args: {
    threadId: string;
    viewer?: User | undefined;
  },
): Promise<ThreadSourceTask | undefined> {
  const execution = await readThreadAutomationRun(app, args.threadId);
  if (!execution) return undefined;
  const dispatchId = getDispatchIdForThread(args.threadId);
  const base = {
    kind: execution.kind,
    ...(dispatchId
      ? { triggerMessageId: getDispatchInputMessageId(dispatchId) }
      : undefined),
  };
  if (!args.viewer) return base;
  const candidate = await resolveViewerTaskCandidate(
    app,
    args.viewer,
    execution.automationId,
  );
  if (!candidate) return base;
  const credential = await readRunCredential(
    app,
    dispatchId,
    candidate.task.createdBy,
  );
  if (candidate.kind === "scheduled") {
    const instruction = displayText(
      automationTaskDescription(candidate.task.task),
      "Untitled scheduled automation",
    );
    const schedule = candidate.task.schedule.description.trim();
    return {
      ...base,
      ...credential,
      id: candidate.task.id,
      kind: "scheduled",
      label: instruction,
      title: taskDisplayTitle(
        candidate.task.title,
        instruction,
        "Untitled scheduled automation",
      ),
      ...(schedule ? { triggerLabel: schedule } : undefined),
    };
  }
  const instruction = displayText(
    automationTaskDescription(candidate.task.task),
    "Untitled event automation",
  );
  const { events, label } = candidate.task.trigger;
  return {
    ...base,
    ...credential,
    id: candidate.task.id,
    kind: "event",
    label: instruction,
    title: taskDisplayTitle(
      candidate.task.title,
      instruction,
      "Untitled event automation",
    ),
    triggerLabel:
      events.length === 1 ? `${label} ${eventActionLabel(events[0]!)}` : label,
  };
}
