import type { AppContext } from "@/app/context-types";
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
import { automationTaskDescription } from "@/chat/automations/task";
import {
  automationEventCatalog,
  type EventCatalog,
  registeredEventTriggerProblems,
} from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  inboxItemRequestSchema,
  type InboxItemRequest,
} from "@/chat/inbox-items/request";
import { USER_INPUT_LIMITS } from "@/chat/inbox-items/user-input-request";
import { eventAutomationTriggerSchema } from "@/chat/event-automations/types";
import { mapBounded } from "@/chat/fan-out";
import {
  dismissOpenInboxItems,
  insertInboxItem,
  updateInboxItemContent,
  type InboxItemContent,
} from "@/chat/inbox-items/store";
import { INBOX_SUBJECT_KINDS } from "@/chat/inbox-items/subjects";
import { fallbackShortTitle } from "@/chat/services/short-title";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAutomationRuns,
  juniorAutomations,
  juniorIdentities,
  juniorInboxItems,
} from "@/db/schema";

// An Automation alert is an Inbox item that the Automation owns. It asks the
// creator to fix an Automation that needs attention: blocked, a trigger that
// the enabled plugins cannot serve, or a last run that failed or blocked.
// These are the rules of the `attention` scope in `collection.ts`. Core adds,
// changes, and closes the alert at each write that can change them. A
// different alert closes the old item and adds a new one. A failed-run alert
// offers Run again and Pause, which core takes (`answerAutomationAlert`).
// An alert that a person closed does not open again. When a person
// dismisses an alert, no alert of that Automation shows again until it
// recovers: it is active, its last run succeeded, and its trigger is
// available.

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

/** The trigger problems of an event Automation with the enabled plugins. */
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

/** Field id of the step that a person picks on a failed-run alert. */
export const AUTOMATION_ALERT_STEP_FIELD_ID = "step";

/** The steps of a failed-run alert, by the label that the person picks. */
export const AUTOMATION_ALERT_STEPS = {
  Pause: "pause",
  "Run again": "run",
} as const;

type AutomationAlertStepLabel = keyof typeof AUTOMATION_ALERT_STEPS;

/** The request that shows a failed-run alert's steps as buttons. */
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

/** The alert that an Automation needs now, if any, as the Inbox orders them. */
function automationAlert(
  row: AutomationRow,
  catalog: EventCatalog,
):
  | {
      body: string;
      /**
       * When the cause of the alert began, such as the end of the run that
       * failed. A person who closed the same text since then saw this alert.
       */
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
      // Only a scheduled Automation can run now. An event one runs when a
      // matching event arrives.
      steps: row.kind === "scheduled" ? ["Run again", "Pause"] : ["Pause"],
    };
  }
  return undefined;
}

/** An Automation with what its alert reads. */
type AlertState = AutomationRow & {
  alertRecoveredAtMs: number | null;
  creatorId: string | null;
  id: string;
  /** Its open alerts, and the ones that a person closed since it recovered. */
  items: Array<{
    body: string | null;
    closedAt: Date | null;
    closedByUserId: string | null;
    id: string;
    status: typeof juniorInboxItems.$inferSelect.status;
    title: string | null;
  }>;
  title: string | null;
};

/** The writes that make the alert of one Automation right. */
type AlertPlan = {
  dismissIds: string[];
  recovered: boolean;
  write?: { content: InboxItemContent; openId?: string };
};

// A person closed the item after the Automation last recovered.
function closedSinceRecovery(): SQL | undefined {
  return and(
    isNotNull(juniorInboxItems.closedByUserId),
    or(
      isNull(juniorAutomations.alertRecoveredAtMs),
      sql`${juniorInboxItems.closedAt} > to_timestamp(${juniorAutomations.alertRecoveredAtMs} / 1000.0)`,
    ),
  );
}

/**
 * Read the alert state of Automations in two statements, however many there
 * are. `lock` locks the Automation rows, so syncs of one Automation run one
 * after another.
 */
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
      title: juniorAutomations.title,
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
      title: juniorInboxItems.title,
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

/** Decide the writes that make an Automation's alert match its state. */
function planAlert(state: AlertState, catalog: EventCatalog): AlertPlan {
  const needed = automationAlert(state, catalog);
  // Nobody can see an alert without a User, so it needs none.
  const alert = state.creatorId ? needed : undefined;
  const open = state.items.filter((item) => item.status === "open");
  // Since the Automation last recovered, a person dismissed one of its
  // alerts, so they stay hidden, or a person closed this same alert, such
  // as with Run again, so it stays closed. The same alert has the same
  // text, and the person closed it after its cause began. An alert that
  // core closed hides nothing.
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
  // An open alert that is not the one needed now is stale. A hidden
  // alert shows nothing, so an open alert with other text closes too,
  // such as a Blocked alert after the Automation is active again.
  const dismissIds = !alert || hidden ? open.map((item) => item.id) : [];
  // Recovered: active, its last run succeeded, and it needs no alert, so
  // its trigger is available. A paused Automation needs no alert, but its
  // problem can still be there, so a pause is no recovery.
  const recovered =
    !needed && state.status === "active" && state.lastRunStatus === "completed";
  if (!alert || !state.creatorId || hidden) {
    return { dismissIds, recovered: recovered && hidden };
  }
  // The Automation's Destination decides who can see its alerts
  // (`inbox-items/owner.ts`).
  const content: InboxItemContent = {
    assignedToEveryone: false,
    assigneeUserIds: [state.creatorId],
    body: alert.body,
    conversationIds: [],
    kind: "action",
    subject: { id: state.id, kind: INBOX_SUBJECT_KINDS.automation },
    ...(alert.steps
      ? { request: stepsRequest(alert.body, alert.steps) }
      : undefined),
    title:
      state.title ??
      fallbackShortTitle(
        automationTaskDescription(state.record.task),
        state.kind === "scheduled"
          ? "Scheduled automation"
          : "Event automation",
      ),
  };
  // The Automation is the subject, so it has at most one open alert. A
  // newer alert or a rename changes that item.
  const [current] = open;
  if (current?.title === content.title && current.body === content.body) {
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

/**
 * Add, change, or close the Automation alert of one Automation, to match
 * its state now. Call it after each write that can change whether the
 * Automation needs attention: a run outcome, a status change, an edit, or a
 * delete. It locks the Automation row, so concurrent calls for one
 * Automation run one after another. It writes nothing when the alert is
 * already right.
 */
export async function syncAutomationAlert(
  app: Pick<AppContext, "config" | "plugins">,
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

/**
 * Sync the alerts that no write to an Automation syncs. A plugin change can
 * make an event trigger unavailable, or available again, with no write to
 * the Automation. An Automation that needed attention before alerts were
 * Inbox items has never synced. The heartbeat calls this. It syncs each
 * event Automation whose trigger cannot work, each one with an open alert,
 * and each blocked or failed Automation that has never had an alert.
 */
export async function syncAutomationAlerts(
  app: Pick<AppContext, "config" | "plugins">,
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
        // An open alert, or a dismiss that hides alerts until a recovery
        // that a fixed trigger can bring without a run. Only an active
        // Automation can recover so; any other status waits for a write.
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
  // Only an Automation whose alert is wrong takes the lock and writes.
  const due = (await readAlertStates(db, ids)).filter((state) =>
    plansWrite(planAlert(state, catalog)),
  );
  await mapBounded(due, (state) =>
    syncAutomationAlert(app, db, state.id, nowMs),
  );
}
