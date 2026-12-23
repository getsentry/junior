import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { syncAutomationAlert } from "@/automations/alert-items";
import { requireAutomationRevision } from "@/automations/revision";
import { automationDestinationId } from "@/automations/destination-id";
import { automationTaskColumns } from "@/db/automation-task";
import { recordAutomationVersion } from "@/automations/versions";
import {
  eventExcluded,
  eventMatches,
  type Event,
  type EventData,
  type EventMatch,
  type User,
} from "@sentry/junior-plugin-api";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorAutomations } from "@/db/schema/automations";
import {
  automationEventCatalog,
  registeredEventTriggerProblems,
  type EventCatalog,
} from "@/chat/events/catalog";
import { logWarn } from "@/chat/logging";
import { clearEventAutomationRuns } from "./run-limit";
import {
  eventAutomationSchema,
  type EventAutomation,
  type EventAutomationStatus,
} from "@/db/event-automation";

type AutomationRow = typeof juniorAutomations.$inferSelect;

export type StoredEventAutomation = EventAutomation & {
  status: EventAutomationStatus;
  statusReason?: string | undefined;
};

async function eventAutomationColumns(
  db: JuniorDatabase,
  task: EventAutomation | StoredEventAutomation,
) {
  const {
    status: _status,
    statusReason: _statusReason,
    title,
    ...definition
  } = task as StoredEventAutomation;
  const {
    createdAtMs: _createdAtMs,
    creatorIdentityId,
    id: _id,
    ...record
  } = eventAutomationSchema.parse(definition);
  return {
    channelId: record.destination.channelId,
    creatorIdentityId,
    creatorSlackUserId: record.createdBy.slackUserId,
    destinationId: await automationDestinationId(db, record.destination),
    identifier: record.trigger.identifier ?? null,
    ...automationTaskColumns(record.task),
    namespace: record.trigger.namespace,
    record,
    teamId: record.destination.teamId,
    title: title?.trim() || null,
  };
}

function eventAutomationRowInput(row: AutomationRow) {
  return {
    ...row.record,
    createdAtMs: row.createdAtMs,
    creatorIdentityId: row.creatorIdentityId,
    id: row.id,
  };
}

export function parseEventAutomationRow(
  row: AutomationRow,
): StoredEventAutomation {
  return withRowFields(
    row,
    eventAutomationSchema.parse(eventAutomationRowInput(row)),
  );
}

function readMatchableEventAutomationRow(
  row: AutomationRow,
): StoredEventAutomation | undefined {
  const parsed = eventAutomationSchema.safeParse(eventAutomationRowInput(row));
  if (parsed.success) return withRowFields(row, parsed.data);
  logWarn("event_automation.row.invalid", {
    "app.task.id": row.id,
    "app.task.type": "event",
    "error.message": parsed.error.message,
  });
  return undefined;
}

function withRowFields(
  row: AutomationRow,
  task: EventAutomation,
): StoredEventAutomation {
  const title = row.title?.trim();
  return {
    ...task,
    status: row.status as EventAutomationStatus,
    ...(row.statusReason ? { statusReason: row.statusReason } : undefined),
    ...(title ? { title } : undefined),
  };
}

function eventAutomationWhere(id: string) {
  return and(eq(juniorAutomations.id, id), eq(juniorAutomations.kind, "event"));
}

function activeEventAutomationWhere() {
  return and(
    eq(juniorAutomations.kind, "event"),
    ne(juniorAutomations.status, "deleted"),
  );
}

export async function getEventAutomation(
  db: JuniorDatabase,
  id: string,
): Promise<StoredEventAutomation | undefined> {
  const rows = await db
    .select()
    .from(juniorAutomations)
    .where(eventAutomationWhere(id))
    .limit(1);
  return rows[0] ? parseEventAutomationRow(rows[0]) : undefined;
}

export async function createEventAutomation(
  app: Pick<BaseContext, "config" | "state"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  task: EventAutomation,
): Promise<StoredEventAutomation> {
  const columns = await eventAutomationColumns(db, task);
  if ((await getEventAutomation(db, task.id))?.status === "deleted") {
    await clearEventAutomationRuns(app, task.id);
  }
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(juniorAutomations)
      .values({
        ...columns,
        createdAtMs: task.createdAtMs,
        id: task.id,
        kind: "event",
        status: "active",
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) {
      const created = parseEventAutomationRow(inserted[0]);
      await recordAutomationVersion(tx, created, undefined);
      await syncAutomationAlert(app, tx, created.id);
      return created;
    }
    const existing = await getEventAutomation(tx, task.id);
    if (!existing) {
      throw new Error(
        `Automation ${task.id} already exists with another kind.`,
      );
    }
    if (existing.status !== "deleted") {
      return existing;
    }
    const rows = await tx
      .update(juniorAutomations)
      .set({
        ...columns,
        status: "active",
        statusReason: null,
      })
      .where(
        and(
          eventAutomationWhere(task.id),
          eq(juniorAutomations.status, "deleted"),
        ),
      )
      .returning();
    if (!rows[0]) {
      return (await getEventAutomation(tx, task.id))!;
    }
    const revived = parseEventAutomationRow(rows[0]);
    await recordAutomationVersion(tx, revived, undefined);
    await syncAutomationAlert(app, tx, revived.id);
    return revived;
  });
}

export async function saveEventAutomation(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  task: EventAutomation,
  expectedRevision?: string,
  editedBy?: EventAutomation["createdBy"],
): Promise<StoredEventAutomation | undefined> {
  const columns = await eventAutomationColumns(db, task);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(juniorAutomations)
      .where(eventAutomationWhere(task.id))
      .for("update");
    const current = rows[0] ? parseEventAutomationRow(rows[0]) : undefined;
    if (expectedRevision !== undefined)
      requireAutomationRevision(current, expectedRevision);
    if (!current || current.status === "deleted") return undefined;
    const updated = await tx
      .update(juniorAutomations)
      .set(columns)
      .where(eventAutomationWhere(task.id))
      .returning();
    const saved = parseEventAutomationRow(updated[0]!);
    await recordAutomationVersion(tx, saved, current, editedBy);
    await syncAutomationAlert(app, tx, saved.id);
    return saved;
  });
}

export async function deleteEventAutomation(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  id: string,
): Promise<StoredEventAutomation | undefined> {
  const rows = await db
    .update(juniorAutomations)
    .set({ status: "deleted" })
    .where(and(eq(juniorAutomations.id, id), activeEventAutomationWhere()))
    .returning();
  if (!rows[0]) return undefined;
  await syncAutomationAlert(app, db, id);
  return parseEventAutomationRow(rows[0]);
}

export async function listDeletedEventAutomationsCreatedBy(
  db: JuniorDatabase,
  user: User,
  limit: number,
): Promise<StoredEventAutomation[]> {
  const identityIds = user.identities.map((identity) => identity.id);
  if (identityIds.length === 0) return [];
  const rows = await db
    .select()
    .from(juniorAutomations)
    .where(
      and(
        inArray(juniorAutomations.creatorIdentityId, identityIds),
        eq(juniorAutomations.kind, "event"),
        eq(juniorAutomations.status, "deleted"),
      ),
    )
    .orderBy(desc(juniorAutomations.createdAtMs), desc(juniorAutomations.id))
    .limit(limit);
  return rows.map(parseEventAutomationRow);
}

function eventIdentifierWhere(identifiers: readonly string[]) {
  return or(
    isNull(juniorAutomations.identifier),
    ...(identifiers.length > 0
      ? [inArray(juniorAutomations.identifier, [...identifiers])]
      : []),
  );
}

function eventTypesWhere(eventTypes: readonly string[]) {
  return or(
    ...eventTypes.map(
      (eventType) =>
        sql`${juniorAutomations.record}->'trigger'->'events' @> ${JSON.stringify([eventType])}::jsonb`,
    ),
  );
}

function eventAutomationGateProblem(
  row: AutomationRow,
  task: StoredEventAutomation,
  identifiers: readonly string[],
  catalog: EventCatalog,
): string | undefined {
  const identifier = task.trigger.identifier;
  if (identifier !== undefined) {
    return identifier === row.identifier && identifiers.includes(identifier)
      ? undefined
      : "The saved trigger has a different identifier from its row.";
  }
  if (row.identifier !== null) {
    return "The saved trigger has no identifier, but its row has one.";
  }
  const problems = registeredEventTriggerProblems(catalog, task.trigger);
  return problems.length > 0
    ? problems.map((problem) => problem.message).join(" ")
    : undefined;
}

async function readGatedEventAutomations(
  db: JuniorDatabase,
  input: {
    catalog: EventCatalog;
    eventTypes: readonly string[];
    identifiers: readonly string[];
    namespace: string;
    teamId: string;
  },
): Promise<StoredEventAutomation[]> {
  const rows = await db
    .select()
    .from(juniorAutomations)
    .where(
      and(
        eq(juniorAutomations.kind, "event"),
        eq(juniorAutomations.teamId, input.teamId),
        eq(juniorAutomations.namespace, input.namespace),
        eventIdentifierWhere(input.identifiers),
        eventTypesWhere(input.eventTypes),
        eq(juniorAutomations.status, "active"),
      ),
    )
    .orderBy(asc(juniorAutomations.createdAtMs), asc(juniorAutomations.id));
  const plugins = automationEventCatalog(input.catalog);
  return rows.flatMap((row) => {
    const task = readMatchableEventAutomationRow(row);
    if (!task) return [];
    const problem = eventAutomationGateProblem(
      row,
      task,
      input.identifiers,
      plugins,
    );
    if (problem === undefined) return [task];
    logWarn("event_automation.gate.rejected", {
      "app.task.id": task.id,
      "app.task.type": "event",
      "app.event_automation.skip_reason": problem,
    });
    return [];
  });
}

function knownMatch(
  match: EventMatch | undefined,
  data: EventData,
): EventMatch | undefined {
  if (!match) return undefined;
  return Object.fromEntries(
    Object.entries(match).filter(([key]) => data[key] !== undefined),
  ) as EventMatch;
}

export async function collectEventAutomationMatchKeys(
  db: JuniorDatabase,
  input: {
    catalog: EventCatalog;
    data?: EventData;
    eventTypes: string[];
    identifiers: string[];
    namespace: string;
    teamId: string;
  },
): Promise<string[]> {
  const eventTypes = [
    ...new Set(
      input.eventTypes.map((eventType) => eventType.trim()).filter(Boolean),
    ),
  ];
  const identifiers = [
    ...new Set(input.identifiers.map((value) => value.trim()).filter(Boolean)),
  ];
  if (eventTypes.length === 0) return [];
  const tasks = await readGatedEventAutomations(db, {
    catalog: input.catalog,
    eventTypes,
    identifiers,
    namespace: input.namespace,
    teamId: input.teamId,
  });
  const keys = new Set<string>();
  for (const task of tasks) {
    if (
      task.trigger.identifier === undefined &&
      input.data &&
      !eventMatches(knownMatch(task.trigger.match, input.data), input.data)
    ) {
      continue;
    }
    for (const key of Object.keys({
      ...task.trigger.match,
      ...task.trigger.exclude,
    })) {
      keys.add(key);
    }
  }
  return [...keys].sort();
}

export async function findMatchingEventAutomations(
  db: JuniorDatabase,
  events: readonly Event[],
  teamId: string,
  catalog: EventCatalog,
): Promise<StoredEventAutomation[][]> {
  const namespace = events[0]?.namespace;
  if (namespace === undefined) return [];
  if (events.some((event) => event.namespace !== namespace)) {
    throw new Error("Events to match must share one namespace.");
  }
  const tasks = await readGatedEventAutomations(db, {
    catalog,
    eventTypes: [...new Set(events.map((event) => event.eventType))],
    identifiers: [...new Set(events.map((event) => event.identifier))],
    namespace,
    teamId,
  });
  return events.map((event) =>
    tasks.filter(
      (task) =>
        (task.trigger.identifier === undefined ||
          task.trigger.identifier === event.identifier) &&
        task.trigger.events.includes(event.eventType) &&
        eventMatches(task.trigger.match, event.data) &&
        !eventExcluded(task.trigger.exclude, event.data),
    ),
  );
}

export async function setEventAutomationStatus(
  app: Pick<BaseContext, "config" | "state"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  id: string,
  status: "active" | "paused",
  revision: string,
): Promise<StoredEventAutomation> {
  if (
    status === "active" &&
    (await getEventAutomation(db, id))?.status !== "active"
  ) {
    await clearEventAutomationRuns(app, id);
  }
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(juniorAutomations)
      .where(eventAutomationWhere(id))
      .for("update");
    const current = rows[0] ? parseEventAutomationRow(rows[0]) : undefined;
    requireAutomationRevision(current, revision);
    if (!current || current.status === "deleted")
      throw new Error("Automation no longer exists.");
    const next: Pick<StoredEventAutomation, "status" | "statusReason"> =
      status === "paused"
        ? { status, statusReason: current.statusReason }
        : current.status === "paused" && current.statusReason
          ? { status: "blocked", statusReason: current.statusReason }
          : { status, statusReason: undefined };
    await tx
      .update(juniorAutomations)
      .set({ status: next.status, statusReason: next.statusReason ?? null })
      .where(eventAutomationWhere(id));
    await syncAutomationAlert(app, tx, id);
    const { statusReason: _statusReason, ...rest } = current;
    return {
      ...rest,
      status: next.status,
      ...(next.statusReason ? { statusReason: next.statusReason } : undefined),
    };
  });
}

export async function blockEventAutomation(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  id: string,
  reason: string,
): Promise<boolean> {
  const updated = await db
    .update(juniorAutomations)
    .set({
      status: sql`case when ${juniorAutomations.status} = 'active' then 'blocked' else ${juniorAutomations.status} end`,
      statusReason: reason,
    })
    .where(
      and(
        eventAutomationWhere(id),
        or(
          eq(juniorAutomations.status, "active"),
          and(
            eq(juniorAutomations.status, "paused"),
            sql`${juniorAutomations.statusReason} is distinct from ${reason}`,
          ),
        ),
      ),
    )
    .returning({ status: juniorAutomations.status });
  if (updated[0]) await syncAutomationAlert(app, db, id);
  return updated[0]?.status === "blocked";
}
