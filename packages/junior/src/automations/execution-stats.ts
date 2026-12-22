import type { AppContext } from "@/app/context-types";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { syncAutomationAlert } from "@/automations/alert-items";
import type { JuniorDatabase } from "@/db/db";
import { logWarn } from "@/chat/logging";
import { reloadWidgets } from "@/chat/notifications/widget-push";
import { juniorIdentities } from "@/db/schema/identities";
import { threadCostOf } from "./run-cost";
import { microUsdToUsd } from "@/db/micro-usd";
import { fallbackShortTitle } from "@/chat/services/short-title";
import {
  automationTaskDescription,
  automationTaskSchema,
} from "@/automations/task";
import { agentTurnCostUsd, agentTurnTotalTokens } from "@/usage";
import { juniorThreads } from "@/db/schema/threads";
import { juniorAutomations } from "@/db/schema/automations";
import {
  juniorAutomationRuns,
  type AutomationRunStatus,
} from "@/db/schema/automation-runs";
import { juniorAutomationVersions } from "@/db/schema/automation-versions";
import { AUTOMATION_RECENT_RUN_LIMIT } from "@/automations/schema";

export const AUTOMATION_EXECUTION_TYPES = ["scheduled", "event"] as const;
export const AUTOMATION_EXECUTION_STATUSES = [
  "blocked",
  "completed",
  "failed",
] as const satisfies readonly AutomationRunStatus[];

export type AutomationExecutionStatus =
  (typeof AUTOMATION_EXECUTION_STATUSES)[number];

function isExecution(): SQL {
  return and(
    inArray(juniorAutomationRuns.status, [...AUTOMATION_EXECUTION_STATUSES]),
    isNotNull(juniorAutomationRuns.completedAtMs),
  )!;
}

export type AutomationExecutionType =
  (typeof AUTOMATION_EXECUTION_TYPES)[number];

export type AutomationRunWindows = {
  1: number;
  7: number;
  30: number;
  90: number;
};

export type AutomationCostWindows = AutomationRunWindows;

export type AutomationRecentRun = {
  durationMs?: number;
  executedAt: string;
  status: AutomationExecutionStatus;
};

export type AutomationRowStats = {
  lastRunStatus?: AutomationExecutionStatus;
  lastThreadId?: string;
  lastExecutedAtMs?: number;
  recentRuns: AutomationRecentRun[];
};

export type AutomationExecutionSummary = AutomationRowStats & {
  costUsd: AutomationCostWindows;
  runs: AutomationRunWindows;
  totalCostUsd: number;
  totalRuns: number;
};

const EMPTY_RUN_WINDOWS: AutomationRunWindows = { 1: 0, 7: 0, 30: 0, 90: 0 };

export function emptyAutomationRunWindows(): AutomationRunWindows {
  return { ...EMPTY_RUN_WINDOWS };
}

export type AutomationExecutionRecord = {
  automationVersion?: number;
  threadId?: string;
  costUsd?: number;
  credentialMode?: "creator" | "system";
  durationMs?: number;
  error?: string;
  executedAt: string;
  executionId: string;
  scheduledFor?: string;
  startedAt?: string;
  status: AutomationExecutionStatus;
  title?: string;
  totalTokens?: number;
};

export type AutomationRunRecord = AutomationExecutionRecord & {
  kind: AutomationExecutionType;
  automationId: string;
};

export type AutomationExecutionStatusDay = {
  blocked: number;
  completed: number;
  costUsd: number;
  date: string;
  failed: number;
};

function utcDate(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function emptyStatusDay(date: string): AutomationExecutionStatusDay {
  return { blocked: 0, completed: 0, costUsd: 0, date, failed: 0 };
}

export function existingThreadId(threadId: string): SQL {
  return sql`(select ${juniorThreads.threadId} from ${juniorThreads} where ${juniorThreads.threadId} = ${threadId})`;
}

export async function linkAutomationRunThread(
  app: Pick<AppContext, "sql">,
  args: {
    threadId: string;
    runId: string;
  },
): Promise<void> {
  await app.sql
    .db()
    .update(juniorAutomationRuns)
    .set({ threadId: existingThreadId(args.threadId) })
    .where(
      and(
        eq(juniorAutomationRuns.id, args.runId),
        isNull(juniorAutomationRuns.threadId),
      ),
    );
}

export async function refreshAutomationLastRun(
  app: Pick<AppContext, "config" | "plugins">,
  db: JuniorDatabase,
  automationId: string,
): Promise<void> {
  const latest = (column: SQL) =>
    sql`(select ${column} from ${juniorAutomationRuns} where ${juniorAutomationRuns.automationId} = ${automationId} and ${isExecution()} order by ${juniorAutomationRuns.completedAtMs} desc, ${juniorAutomationRuns.id} desc limit 1)`;
  await db
    .update(juniorAutomations)
    .set({
      lastRunId: latest(sql`${juniorAutomationRuns.id}`),
    })
    .where(eq(juniorAutomations.id, automationId));
  await syncAutomationAlert(app, db, automationId);
}

export async function recordAutomationExecution(
  app: Pick<AppContext, "apns" | "config" | "plugins" | "sql">,
  automationId: string,
  options: {
    threadId?: string;
    errorMessage?: string | undefined;
    executionId: string;
    nowMs?: number;
    status?: AutomationExecutionStatus;
  },
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const status = options.status ?? "completed";
  const outcome = {
    completedAtMs: nowMs,
    errorMessage: options.errorMessage ?? null,
    status,
  };
  let creatorUserId: string | null | undefined;
  try {
    creatorUserId = await app.sql.db().transaction(async (tx) => {
      await tx
        .insert(juniorAutomationRuns)
        .values({
          id: options.executionId,
          automationId,
          threadId: options.threadId
            ? existingThreadId(options.threadId)
            : null,
          costMicroUsd: options.threadId
            ? threadCostOf(options.threadId)
            : null,
          ...outcome,
        })
        .onConflictDoUpdate({
          target: juniorAutomationRuns.id,
          set: {
            ...outcome,
            threadId: sql`coalesce(${juniorAutomationRuns.threadId}, excluded.conversation_id)`,
            costMicroUsd: threadCostOf(
              sql`coalesce(${juniorAutomationRuns.threadId}, excluded.conversation_id)`,
            ),
          },
          setWhere: inArray(juniorAutomationRuns.status, [
            "pending",
            "running",
          ]),
        });
      await refreshAutomationLastRun(app, tx, automationId);
      const [creator] = await tx
        .select({ userId: juniorIdentities.userId })
        .from(juniorAutomations)
        .innerJoin(
          juniorIdentities,
          eq(juniorIdentities.id, juniorAutomations.creatorIdentityId),
        )
        .where(eq(juniorAutomations.id, automationId))
        .limit(1);
      return creator?.userId;
    });
  } catch (error) {
    logWarn("task.execution.stat_failed", {
      error,
      "app.task.execution.id": options.executionId,
      "app.task.execution.status": status,
      "app.task.execution.task_id": automationId,
    });
    return;
  }
  if (creatorUserId) await reloadWidgets(app, [creatorUserId]);
}

export async function readAutomationExecutionSummaries(
  app: Pick<AppContext, "sql">,
  automationIds: string[],
  options: { nowMs?: number } = {},
): Promise<Map<string, AutomationExecutionSummary>> {
  if (automationIds.length === 0) return new Map();
  const nowMs = options.nowMs ?? Date.now();
  const oneDayAgoMs = nowMs - 1 * 24 * 60 * 60 * 1000;
  const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const thirtyDaysAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000;
  const ninetyDaysAgoMs = nowMs - 90 * 24 * 60 * 60 * 1000;
  const db = app.sql.db();
  const costSince = (sinceMs: number) =>
    sql<number>`coalesce(sum(${juniorAutomationRuns.costMicroUsd}) filter (where ${juniorAutomationRuns.completedAtMs} >= ${sinceMs}), 0)::bigint`.mapWith(
      Number,
    );
  const summaryRows = db
    .select({
      costLast1Day: costSince(oneDayAgoMs),
      costLast7Days: costSince(sevenDaysAgoMs),
      costLast30Days: costSince(thirtyDaysAgoMs),
      costLast90Days: costSince(ninetyDaysAgoMs),
      runsLast1Day: sql<number>`count(*) filter (where ${juniorAutomationRuns.completedAtMs} >= ${oneDayAgoMs})::int`,
      runsLast7Days: sql<number>`count(*) filter (where ${juniorAutomationRuns.completedAtMs} >= ${sevenDaysAgoMs})::int`,
      runsLast30Days: sql<number>`count(*) filter (where ${juniorAutomationRuns.completedAtMs} >= ${thirtyDaysAgoMs})::int`,
      runsLast90Days: sql<number>`count(*) filter (where ${juniorAutomationRuns.completedAtMs} >= ${ninetyDaysAgoMs})::int`,
      automationId: juniorAutomationRuns.automationId,
      totalCostMicroUsd:
        sql<number>`coalesce(sum(${juniorAutomationRuns.costMicroUsd}), 0)::bigint`.mapWith(
          Number,
        ),
      totalRuns: sql<number>`count(*)::int`,
    })
    .from(juniorAutomationRuns)
    .where(
      and(
        isExecution(),
        inArray(juniorAutomationRuns.automationId, automationIds),
      ),
    )
    .groupBy(juniorAutomationRuns.automationId);
  const [rows, rowStats] = await Promise.all([
    summaryRows,
    readAutomationRowStats(app, automationIds),
  ]);
  return new Map(
    rows.map((row) => [
      row.automationId,
      {
        ...rowStats.get(row.automationId)!,
        costUsd: {
          1: microUsdToUsd(row.costLast1Day),
          7: microUsdToUsd(row.costLast7Days),
          30: microUsdToUsd(row.costLast30Days),
          90: microUsdToUsd(row.costLast90Days),
        },
        runs: {
          1: row.runsLast1Day,
          7: row.runsLast7Days,
          30: row.runsLast30Days,
          90: row.runsLast90Days,
        },
        totalCostUsd: microUsdToUsd(row.totalCostMicroUsd),
        totalRuns: row.totalRuns,
      },
    ]),
  );
}

export async function readAutomationRowStats(
  app: Pick<AppContext, "sql">,
  automationIds: string[],
): Promise<Map<string, AutomationRowStats>> {
  if (automationIds.length === 0) return new Map();
  const db = app.sql.db();
  const recent = db
    .select({
      threadId: juniorAutomationRuns.threadId,
      durationMs: juniorThreads.durationMs,
      executedAtMs: juniorAutomationRuns.completedAtMs,
      executionId: juniorAutomationRuns.id,
      status: juniorAutomationRuns.status,
    })
    .from(juniorAutomationRuns)
    .leftJoin(juniorThreads, executionThread())
    .where(
      and(
        isExecution(),
        eq(juniorAutomationRuns.automationId, juniorAutomations.id),
      ),
    )
    .orderBy(
      desc(juniorAutomationRuns.completedAtMs),
      desc(juniorAutomationRuns.id),
    )
    .limit(AUTOMATION_RECENT_RUN_LIMIT)
    .as("recent_run");
  const rows = await db
    .select({
      automationId: juniorAutomations.id,
      threadId: recent.threadId,
      durationMs: recent.durationMs,
      executedAtMs: recent.executedAtMs,
      status: recent.status,
    })
    .from(juniorAutomations)
    .innerJoinLateral(recent, sql`true`)
    .where(inArray(juniorAutomations.id, automationIds))
    .orderBy(
      juniorAutomations.id,
      asc(recent.executedAtMs),
      asc(recent.executionId),
    );
  const byAutomation = new Map<string, AutomationRowStats>();
  for (const row of rows) {
    const durationMs = positiveDuration(row.durationMs);
    const status = row.status as AutomationExecutionStatus;
    const executedAtMs = row.executedAtMs!;
    const stats = byAutomation.get(row.automationId) ?? { recentRuns: [] };
    stats.recentRuns.push({
      ...(durationMs !== undefined ? { durationMs } : undefined),
      executedAt: new Date(executedAtMs).toISOString(),
      status,
    });
    byAutomation.set(row.automationId, {
      recentRuns: stats.recentRuns,
      lastRunStatus: status,
      lastExecutedAtMs: executedAtMs,
      ...(row.threadId ? { lastThreadId: row.threadId } : undefined),
    });
  }
  return byAutomation;
}

function positiveDuration(value: number | null): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

export async function readAutomationExecutionByThreadId(
  app: Pick<AppContext, "sql">,
  args: {
    threadId: string;
  },
): Promise<
  | {
      kind: AutomationExecutionType;
      automationId: string;
      fromOutside: boolean;
      runId: string;
    }
  | undefined
> {
  const [row] = await app.sql
    .db()
    .select({
      kind: juniorAutomations.kind,
      automationId: juniorAutomationRuns.automationId,
      fromOutside: juniorAutomationRuns.fromOutside,
      runId: juniorAutomationRuns.id,
    })
    .from(juniorAutomationRuns)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationRuns.automationId),
    )
    .where(eq(juniorAutomationRuns.threadId, args.threadId))
    .limit(1);
  return row;
}

export async function readAutomationTitlesByThreadId(
  app: Pick<AppContext, "sql">,
  threads: ReadonlyArray<{
    threadId: string;
    title?: string | null | undefined;
  }>,
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const untitledIds = threads.flatMap((thread) =>
    thread.title ? [] : [thread.threadId],
  );
  if (untitledIds.length === 0) return titles;
  const rows = await app.sql
    .db()
    .select({
      threadId: juniorAutomationRuns.threadId,
      task: sql<unknown>`${juniorAutomations.record}->'task'`,
      title: juniorAutomations.title,
    })
    .from(juniorAutomationRuns)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationRuns.automationId),
    )
    .where(inArray(juniorAutomationRuns.threadId, untitledIds));
  for (const row of rows) {
    const title =
      row.title?.trim() ||
      fallbackShortTitle(
        automationTaskDescription(automationTaskSchema.parse(row.task)),
        "",
      );
    if (row.threadId && title) titles.set(row.threadId, title);
  }
  return titles;
}

export async function readAutomationExecutions(
  app: Pick<AppContext, "sql">,
  args: {
    automationId: string;
    limit: number;
    before?: { executedAtMs: number; executionId: string };
  },
): Promise<AutomationExecutionRecord[]> {
  const rows = await app.sql
    .db()
    .select(executionColumns)
    .from(juniorAutomationRuns)
    .leftJoin(juniorThreads, executionThread())
    .leftJoin(juniorAutomationVersions, executionVersion())
    .where(
      and(
        isExecution(),
        eq(juniorAutomationRuns.automationId, args.automationId),
        args.before
          ? or(
              lt(juniorAutomationRuns.completedAtMs, args.before.executedAtMs),
              and(
                eq(
                  juniorAutomationRuns.completedAtMs,
                  args.before.executedAtMs,
                ),
                lt(juniorAutomationRuns.id, args.before.executionId),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(
      desc(juniorAutomationRuns.completedAtMs),
      desc(juniorAutomationRuns.id),
    )
    .limit(args.limit);
  return rows.map((row) => mapAutomationExecutionRecord(row));
}

export async function readAutomationRuns(
  app: Pick<AppContext, "sql">,
  args: {
    automationIds: string[];
    limit: number;
  },
): Promise<AutomationRunRecord[]> {
  if (args.automationIds.length === 0) return [];
  const rows = await app.sql
    .db()
    .select({
      ...executionColumns,
      kind: juniorAutomations.kind,
      automationId: juniorAutomationRuns.automationId,
    })
    .from(juniorAutomationRuns)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationRuns.automationId),
    )
    .leftJoin(juniorThreads, executionThread())
    .leftJoin(juniorAutomationVersions, executionVersion())
    .where(
      and(
        isExecution(),
        inArray(juniorAutomationRuns.automationId, args.automationIds),
      ),
    )
    .orderBy(
      desc(juniorAutomationRuns.completedAtMs),
      desc(juniorAutomationRuns.id),
    )
    .limit(args.limit);
  return rows.map((row) => ({
    ...mapAutomationExecutionRecord(row),
    kind: row.kind,
    automationId: row.automationId,
  }));
}

const executionColumns = {
  automationVersion: juniorAutomationRuns.automationVersion,
  threadId: juniorAutomationRuns.threadId,
  credentialMode: sql<
    string | null
  >`${juniorAutomationVersions.definition}->>'credentialMode'`,
  durationMs: juniorThreads.durationMs,
  errorMessage: juniorAutomationRuns.errorMessage,
  executedAtMs: juniorAutomationRuns.completedAtMs,
  executionId: juniorAutomationRuns.id,
  scheduledForMs: juniorAutomationRuns.scheduledForMs,
  startedAtMs: juniorAutomationRuns.startedAtMs,
  status: juniorAutomationRuns.status,
  title: juniorThreads.title,
  usage: juniorThreads.usage,
};

function executionThread(): SQL {
  return eq(juniorThreads.threadId, juniorAutomationRuns.threadId);
}

function executionVersion(): SQL {
  return and(
    eq(
      juniorAutomationVersions.automationId,
      juniorAutomationRuns.automationId,
    ),
    eq(
      juniorAutomationVersions.version,
      juniorAutomationRuns.automationVersion,
    ),
  )!;
}

function isoTime(ms: number | null): string | undefined {
  return ms === null ? undefined : new Date(ms).toISOString();
}

function mapAutomationExecutionRecord(row: {
  automationVersion: number | null;
  threadId: string | null;
  credentialMode: string | null;
  durationMs: number | null;
  errorMessage: string | null;
  executedAtMs: number | null;
  executionId: string;
  scheduledForMs: number | null;
  startedAtMs: number | null;
  status: AutomationRunStatus;
  title: string | null;
  usage: Parameters<typeof agentTurnCostUsd>[0] | null;
}): AutomationExecutionRecord {
  const title = row.title?.trim();
  const costUsd = agentTurnCostUsd(row.usage ?? undefined);
  const totalTokens = agentTurnTotalTokens(row.usage ?? undefined);
  const durationMs = positiveDuration(row.durationMs);
  const error = row.errorMessage?.trim();
  const scheduledFor = isoTime(row.scheduledForMs);
  const startedAt = isoTime(row.startedAtMs);
  return {
    ...(row.automationVersion !== null
      ? { automationVersion: row.automationVersion }
      : undefined),
    ...(row.threadId ? { threadId: row.threadId } : undefined),
    ...(costUsd !== undefined ? { costUsd } : undefined),
    ...(row.credentialMode === "creator" || row.credentialMode === "system"
      ? { credentialMode: row.credentialMode }
      : undefined),
    ...(durationMs !== undefined ? { durationMs } : undefined),
    ...(error ? { error } : undefined),
    executedAt: new Date(row.executedAtMs!).toISOString(),
    executionId: row.executionId,
    ...(scheduledFor ? { scheduledFor } : undefined),
    ...(startedAt ? { startedAt } : undefined),
    status: row.status as AutomationExecutionStatus,
    ...(title ? { title } : undefined),
    ...(totalTokens !== undefined ? { totalTokens } : undefined),
  };
}

export async function readAutomationExecutionStatusDays(
  app: Pick<AppContext, "sql">,
  args: {
    automationId: string;
    dayCount?: number;
    nowMs?: number;
  },
): Promise<AutomationExecutionStatusDay[]> {
  const dayCount = args.dayCount ?? 90;
  const nowMs = args.nowMs ?? Date.now();
  const end = utcDate(nowMs);
  const endMs = Date.parse(`${end}T23:59:59.999Z`);
  const startMs =
    Date.parse(`${end}T00:00:00.000Z`) - (dayCount - 1) * 86_400_000;
  const executionDate = sql<string>`to_char(to_timestamp(${juniorAutomationRuns.completedAtMs} / 1000.0) at time zone 'UTC', 'YYYY-MM-DD')`;
  const rows = await readExecutionStatusBuckets(app, {
    automationId: args.automationId,
    bucket: executionDate,
    endMs,
    startMs,
  });

  const byDate = new Map<string, AutomationExecutionStatusDay>();
  for (let offset = 0; offset < dayCount; offset += 1) {
    const date = utcDate(startMs + offset * 86_400_000);
    byDate.set(date, emptyStatusDay(date));
  }
  applyExecutionStatusBuckets(byDate, rows);
  return [...byDate.values()];
}

export async function readAutomationExecutionStatusHours(
  app: Pick<AppContext, "sql">,
  args: {
    automationId: string;
    hourCount?: number;
    nowMs?: number;
  },
): Promise<AutomationExecutionStatusDay[]> {
  const hourCount = args.hourCount ?? 7 * 24;
  const nowMs = args.nowMs ?? Date.now();
  const end = new Date(nowMs);
  end.setUTCMinutes(0, 0, 0);
  const endMs = end.getTime() + 3_599_999;
  const startMs = end.getTime() - (hourCount - 1) * 3_600_000;
  const executionHour = sql<string>`to_char(to_timestamp(${juniorAutomationRuns.completedAtMs} / 1000.0) at time zone 'UTC', 'YYYY-MM-DD"T"HH24')`;
  const rows = await readExecutionStatusBuckets(app, {
    automationId: args.automationId,
    bucket: executionHour,
    endMs,
    startMs,
  });

  const byHour = new Map<string, AutomationExecutionStatusDay>();
  for (let offset = 0; offset < hourCount; offset += 1) {
    const date = new Date(startMs + offset * 3_600_000)
      .toISOString()
      .slice(0, 13);
    byHour.set(date, emptyStatusDay(date));
  }
  applyExecutionStatusBuckets(byHour, rows);
  return [...byHour.values()];
}

function applyExecutionStatusBuckets(
  buckets: Map<string, AutomationExecutionStatusDay>,
  rows: Awaited<ReturnType<typeof readExecutionStatusBuckets>>,
): void {
  const costMicroUsd = new Map<AutomationExecutionStatusDay, number>();
  for (const row of rows) {
    const bucket = buckets.get(row.date);
    if (!bucket) continue;
    if (row.status === "completed") bucket.completed = row.count;
    else if (row.status === "failed") bucket.failed = row.count;
    else if (row.status === "blocked") bucket.blocked = row.count;
    costMicroUsd.set(
      bucket,
      (costMicroUsd.get(bucket) ?? 0) + (row.costMicroUsd ?? 0),
    );
  }
  for (const [bucket, microUsd] of costMicroUsd) {
    bucket.costUsd = microUsdToUsd(microUsd);
  }
}

async function readExecutionStatusBuckets(
  app: Pick<AppContext, "sql">,
  args: {
    automationId: string;
    bucket: SQL<string>;
    endMs: number;
    startMs: number;
  },
) {
  return await app.sql
    .db()
    .select({
      count: count(),
      costMicroUsd: sql<
        number | null
      >`SUM(${juniorAutomationRuns.costMicroUsd})::bigint`.mapWith(Number),
      date: args.bucket,
      status: juniorAutomationRuns.status,
    })
    .from(juniorAutomationRuns)
    .where(
      and(
        isExecution(),
        eq(juniorAutomationRuns.automationId, args.automationId),
        gte(juniorAutomationRuns.completedAtMs, args.startMs),
        lte(juniorAutomationRuns.completedAtMs, args.endMs),
      ),
    )
    .groupBy(args.bucket, juniorAutomationRuns.status)
    .orderBy(asc(args.bucket), asc(juniorAutomationRuns.status));
}
