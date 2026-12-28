import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import {
  automationVersionSchema,
  type AutomationVersion,
} from "@/automations/schema";
import type { JuniorDatabase } from "@/db/db";
import { juniorAutomationVersions } from "@/db/schema/automation-versions";
import { juniorAutomations } from "@/db/schema/automations";
import type { EventAutomation } from "@/db/event-automation";
import type { ScheduledAutomation } from "@/db/scheduled-automation";
import { canonicalJson } from "./revision";

type VersionedAutomation = ScheduledAutomation | EventAutomation;

export function automationDefinition(task: VersionedAutomation) {
  const common = {
    title: task.title?.trim() || null,
    task: task.task,
    credentialMode: task.credentialMode,
    ...(task.modelId ? { modelId: task.modelId } : undefined),
    destination: task.destination,
    outcomes: task.outcomes,
  };
  return "schedule" in task
    ? { ...common, schedule: task.schedule }
    : { ...common, trigger: task.trigger };
}

export function sameDefinitionValue(left: unknown, right: unknown): boolean {
  return (
    JSON.stringify(canonicalJson(left)) === JSON.stringify(canonicalJson(right))
  );
}

export async function recordAutomationVersion(
  db: JuniorDatabase,
  task: VersionedAutomation,
  current: VersionedAutomation | undefined,
  editedBy?: EventAutomation["createdBy"],
): Promise<void> {
  const definition = automationDefinition(task);
  if (current && sameDefinitionValue(automationDefinition(current), definition))
    return;
  await db.insert(juniorAutomationVersions).values({
    automationId: task.id,
    version: sql`(
      SELECT coalesce(max(${juniorAutomationVersions.version}), 0) + 1
      FROM ${juniorAutomationVersions}
      WHERE ${juniorAutomationVersions.automationId} = ${task.id}
    )`,
    createdAtMs: Date.now(),
    editedBy: editedBy ?? (current ? null : task.createdBy),
    definition,
  });
}

export function automationVersionOf(task: VersionedAutomation): SQL {
  return sql`(
    SELECT max(${juniorAutomationVersions.version})
    FROM ${juniorAutomationVersions}
    WHERE ${juniorAutomationVersions.automationId} = ${task.id}
      AND ${juniorAutomationVersions.definition} = ${JSON.stringify(automationDefinition(task))}::jsonb
  )`;
}

const versionColumns = {
  createdAtMs: juniorAutomationVersions.createdAtMs,
  definition: juniorAutomationVersions.definition,
  editedBy: juniorAutomationVersions.editedBy,
  kind: juniorAutomations.kind,
  version: juniorAutomationVersions.version,
};

function parseVersionRow(row: {
  createdAtMs: number;
  definition: unknown;
  editedBy: unknown;
  kind: "scheduled" | "event";
  version: number;
}): AutomationVersion {
  // oxlint-disable-next-line junior/no-response-schema-parse -- Stored read: the definition and editor come from the database as unknown.
  return automationVersionSchema.parse({
    kind: row.kind,
    version: row.version,
    createdAt: new Date(row.createdAtMs).toISOString(),
    editedBy: row.editedBy,
    definition: row.definition,
  });
}

export async function readAutomationVersion(
  db: JuniorDatabase,
  automationId: string,
  version: number,
): Promise<AutomationVersion | undefined> {
  const [row] = await db
    .select(versionColumns)
    .from(juniorAutomationVersions)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationVersions.automationId),
    )
    .where(
      and(
        eq(juniorAutomationVersions.automationId, automationId),
        eq(juniorAutomationVersions.version, version),
      ),
    )
    .limit(1);
  return row ? parseVersionRow(row) : undefined;
}

export async function listAutomationVersions(
  db: JuniorDatabase,
  automationId: string,
  limit: number,
): Promise<AutomationVersion[]> {
  const rows = await db
    .select(versionColumns)
    .from(juniorAutomationVersions)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationVersions.automationId),
    )
    .where(eq(juniorAutomationVersions.automationId, automationId))
    .orderBy(desc(juniorAutomationVersions.version))
    .limit(limit);
  return rows.map(parseVersionRow);
}
