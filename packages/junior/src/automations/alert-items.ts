import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  automationEventCatalog,
  type EventCatalog,
  registeredEventTriggerProblems,
} from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  inboxItemRequestSchema,
  type InboxItemRequest,
} from "@/questions/request";
import { USER_INPUT_LIMITS } from "@/questions/user-input-request";
import { eventAutomationTriggerSchema } from "@/db/event-automation";
import { mapBounded } from "@/fan-out";
import {
  dismissOpenInboxItems,
  insertInboxItem,
  updateInboxItemContent,
  type InboxItemContent,
} from "@/inbox-items/store";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAutomationRuns,
  juniorAutomations,
  juniorIdentities,
  juniorInboxItems,
} from "@/db/schema";

type AutomationRow = {
  kind: "scheduled" | "event";
  lastRunEndedAtMs: number | null;
  lastRunError: string | null;
  lastRunId: string | null;
  lastRunStatus: string | null;
  record: typeof juniorAutomations.$inferSelect.record;
  status: typeof juniorAutomations.$inferSelect.status;
  statusReason: string | null;
};

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function triggerProblems(
  record: AutomationRow["record"],
  catalog: EventCatalog,
): string[] {
  if (!("trigger" in record)) return [];
  const trigger = eventAutomationTriggerSchema.safeParse(record.trigger);
  if (!trigger.success) return ["The trigger is not valid."];
  return registeredEventTriggerProblems(catalog, trigger.data).map(
    (problem) => problem.message,
  );
}

export const AUTOMATION_ALERT_STEP_FIELD_ID = "step";

export const AUTOMATION_ALERT_STEPS = {
  Pause: "pause",
  "Run again": "run",
} as const;

type AutomationAlertStepLabel = keyof typeof AUTOMATION_ALERT_STEPS;

function stepsRequest(
  body: string,
  steps: readonly AutomationAlertStepLabel[],
): InboxItemRequest {
  return inboxItemRequestSchema.parse({
    question: body.slice(0, USER_INPUT_LIMITS.maxQuestionChars),
    fields: [
      {
        id: AUTOMATION_ALERT_STEP_FIELD_ID,
        kind: "choice",
        label: "Next step",
        options: steps.map((label) => ({ label })),
      },
    ],
  });
}

function automationAlert(
  row: AutomationRow,
  catalog: EventCatalog,
):
  | {
      body: string;
      sinceMs?: number;
      steps?: AutomationAlertStepLabel[];
    }
  | undefined {
  if (
    row.status === "paused" ||
    row.status === "completed" ||
    row.status === "deleted"
  ) {
    return undefined;
  }
  if (row.status === "blocked") {
    const reason = row.statusReason ? oneLine(row.statusReason) : undefined;
    return {
      body: reason
        ? `Blocked: ${reason} Fix the problem, then resume it.`
        : "Blocked. Fix the problem, then resume it.",
      ...(row.lastRunEndedAtMs === null
        ? undefined
        : { sinceMs: row.lastRunEndedAtMs }),
    };
  }
  const problems =
    row.kind === "event" ? triggerProblems(row.record, catalog) : [];
  if (problems.length > 0) {
    return {
      body: `Trigger unavailable: ${problems.join(" ")} Update the trigger.`,
    };
  }
  if (row.lastRunStatus === "failed" || row.lastRunStatus === "blocked") {
    const error = row.lastRunError ? oneLine(row.lastRunError) : undefined;
    return {
      body: `Last run ${row.lastRunStatus}${error ? `: ${error}` : "."}`,
      ...(row.lastRunEndedAtMs === null
        ? undefined
        : { sinceMs: row.lastRunEndedAtMs }),
      steps: row.kind === "scheduled" ? ["Run again", "Pause"] : ["Pause"],
    };
  }
  return undefined;
}

type AlertState = AutomationRow & {
  alertRecoveredAtMs: number | null;
  creatorId: string | null;
  id: string;
  items: Array<{
    body: string | null;
    closedAt: Date | null;
    closedByUserId: string | null;
    id: string;
    status: typeof juniorInboxItems.$inferSelect.status;
  }>;
};

type AlertPlan = {
  dismissIds: string[];
  recovered: boolean;
  write?: { content: InboxItemContent; openId?: string };
};

function closedSinceRecovery(): SQL | undefined {
  return and(
    isNotNull(juniorInboxItems.closedByUserId),
    or(
      isNull(juniorAutomations.alertRecoveredAtMs),
      sql`${juniorInboxItems.closedAt} > to_timestamp(${juniorAutomations.alertRecoveredAtMs} / 1000.0)`,
    ),
  );
}

async function readAlertStates(
  db: JuniorDatabase,
  automationIds: readonly string[],
  options: { lock?: boolean } = {},
): Promise<AlertState[]> {
  if (automationIds.length === 0) return [];
  const query = db
    .select({
      alertRecoveredAtMs: juniorAutomations.alertRecoveredAtMs,
      creatorId: juniorIdentities.userId,
      id: juniorAutomations.id,
      kind: juniorAutomations.kind,
      lastRunEndedAtMs: sql<
        number | null
      >`coalesce(${juniorAutomationRuns.completedAtMs}, ${juniorAutomationRuns.startedAtMs})`.mapWith(
        (value: string | number | null) =>
          value === null ? null : Number(value),
      ),
      lastRunError: juniorAutomationRuns.errorMessage,
      lastRunId: juniorAutomations.lastRunId,
      lastRunStatus: juniorAutomationRuns.status,
      record: juniorAutomations.record,
      status: juniorAutomations.status,
      statusReason: juniorAutomations.statusReason,
    })
    .from(juniorAutomations)
    .leftJoin(
      juniorAutomationRuns,
      eq(juniorAutomationRuns.id, juniorAutomations.lastRunId),
    )
    .leftJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorAutomations.creatorIdentityId),
    )
    .where(inArray(juniorAutomations.id, [...automationIds]));
  const rows = options.lock
    ? await query.for("update", { of: juniorAutomations })
    : await query;
  if (rows.length === 0) return [];
  const items = await db
    .select({
      automationId: juniorInboxItems.subjectId,
      body: juniorInboxItems.body,
      closedAt: juniorInboxItems.closedAt,
      closedByUserId: juniorInboxItems.closedByUserId,
      id: juniorInboxItems.id,
      status: juniorInboxItems.status,
    })
    .from(juniorInboxItems)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorInboxItems.subjectId),
    )
    .where(
      and(
        eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.automation),
        inArray(
          juniorInboxItems.subjectId,
          rows.map((row) => row.id),
        ),
        or(eq(juniorInboxItems.status, "open"), closedSinceRecovery()),
      ),
    );
  return rows.map((row) => ({
    ...row,
    items: items.filter((item) => item.automationId === row.id),
  }));
}

function planAlert(state: AlertState, catalog: EventCatalog): AlertPlan {
  const needed = automationAlert(state, catalog);
  const alert = state.creatorId ? needed : undefined;
  const open = state.items.filter((item) => item.status === "open");
  const hidden = state.items.some(
    (item) =>
      item.closedByUserId !== null &&
      (item.status === "dismissed" ||
        (alert !== undefined &&
          item.body === alert.body &&
          (alert.sinceMs === undefined ||
            (item.closedAt !== null &&
              item.closedAt.getTime() >= alert.sinceMs)))),
  );
  const dismissIds = !alert || hidden ? open.map((item) => item.id) : [];
  const recovered =
    !needed && state.status === "active" && state.lastRunStatus === "completed";
  if (!alert || !state.creatorId || hidden) {
    return { dismissIds, recovered: recovered && hidden };
  }
  const content: InboxItemContent = {
    assignedToEveryone: false,
    assigneeUserIds: [state.creatorId],
    body: alert.body,
    threadIds: [],
    kind: "action",
    subject: { id: state.id, kind: INBOX_SUBJECT_KINDS.automation },
    ...(alert.steps
      ? { request: stepsRequest(alert.body, alert.steps) }
      : undefined),
  };
  const [current] = open;
  if (current?.body === content.body) {
    return { dismissIds, recovered: false };
  }
  return {
    dismissIds,
    recovered: false,
    write: { content, ...(current ? { openId: current.id } : undefined) },
  };
}

function plansWrite(plan: AlertPlan): boolean {
  return (
    plan.dismissIds.length > 0 || plan.recovered || plan.write !== undefined
  );
}

export async function syncAutomationAlert(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  automationId: string,
  nowMs = Date.now(),
): Promise<void> {
  await db.transaction(async (tx) => {
    const [state] = await readAlertStates(tx, [automationId], { lock: true });
    if (!state) return;
    const plan = planAlert(
      state,
      automationEventCatalog(buildEventCatalog(app)),
    );
    await dismissOpenInboxItems(tx, {
      ids: plan.dismissIds,
      nowMs,
      reason: "The Automation no longer needs attention.",
    });
    if (plan.recovered) {
      await tx
        .update(juniorAutomations)
        .set({ alertRecoveredAtMs: nowMs })
        .where(eq(juniorAutomations.id, automationId));
    }
    if (!plan.write) return;
    const { content, openId } = plan.write;
    if (openId) {
      await updateInboxItemContent(tx, { ...content, id: openId, nowMs });
      return;
    }
    await insertInboxItem(app, tx, {
      ...content,
      nowMs,
      owner: { id: automationId, kind: "automation" },
    });
  });
}

export async function syncAutomationAlerts(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  nowMs: number,
): Promise<void> {
  const catalog = automationEventCatalog(buildEventCatalog(app));
  const live = await db
    .select({ id: juniorAutomations.id, record: juniorAutomations.record })
    .from(juniorAutomations)
    .where(
      and(
        eq(juniorAutomations.kind, "event"),
        inArray(juniorAutomations.status, ["active", "blocked"]),
      ),
    );
  const unavailable = live.flatMap((automation) =>
    triggerProblems(automation.record, catalog).length > 0
      ? [automation.id]
      : [],
  );
  const alerted = await db
    .selectDistinct({ id: juniorInboxItems.subjectId })
    .from(juniorInboxItems)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorInboxItems.subjectId),
    )
    .where(
      and(
        eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.automation),
        eq(juniorAutomations.kind, "event"),
        or(
          eq(juniorInboxItems.status, "open"),
          and(
            eq(juniorAutomations.status, "active"),
            eq(juniorInboxItems.status, "dismissed"),
            closedSinceRecovery(),
          ),
        ),
      ),
    );
  const neverAlerted = await db
    .select({ id: juniorAutomations.id })
    .from(juniorAutomations)
    .leftJoin(
      juniorAutomationRuns,
      eq(juniorAutomationRuns.id, juniorAutomations.lastRunId),
    )
    .where(
      and(
        or(
          eq(juniorAutomations.status, "blocked"),
          and(
            eq(juniorAutomations.status, "active"),
            inArray(juniorAutomationRuns.status, ["failed", "blocked"]),
          ),
        ),
        notExists(
          db
            .select({ id: juniorInboxItems.id })
            .from(juniorInboxItems)
            .where(
              and(
                eq(
                  juniorInboxItems.subjectKind,
                  INBOX_SUBJECT_KINDS.automation,
                ),
                eq(juniorInboxItems.subjectId, juniorAutomations.id),
              ),
            ),
        ),
      ),
    );
  const ids = [
    ...new Set([
      ...unavailable,
      ...alerted.map((row) => row.id),
      ...neverAlerted.map((row) => row.id),
    ]),
  ];
  const due = (await readAlertStates(db, ids)).filter((state) =>
    plansWrite(planAlert(state, catalog)),
  );
  await mapBounded(due, (state) =>
    syncAutomationAlert(app, db, state.id, nowMs),
  );
}
