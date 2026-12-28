import type { ThreadsContext } from "@/threads/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";
import type { BaseContext } from "@/base-context";
import { getFirstRunAtMs } from "@/automations/schedules/cadence";
import {
  AutomationEditError,
  requireAutomationSkill,
  requireCredentialStart,
} from "./edit-rules";
import { requireAutomationTaskText } from "./instruction-references";
import type { AutomationCreate } from "./create-schema";
import type { AutomationEditFields } from "./edit-schema";
import type { TaskOutcome, User } from "@sentry/junior-plugin-api";
import type { AutomationEdit, AutomationUpdate } from "@/automations/schema";
import { dismissOpenInboxItems } from "@/inbox-items/store";
import { resolveTaskOutcomes } from "@/chat/task-outcomes";
import {
  deleteEventAutomation,
  saveEventAutomation,
  setEventAutomationStatus,
  type StoredEventAutomation,
} from "@/automations/events/store";
import { editEventAutomation } from "@/automations/events/edit";
import { requireEventAutomationTrigger } from "@/automations/events/tool-support";
import { slackChannelMessageTrigger } from "@/chat/events/slack-channel-messages";
import type { EventAutomation } from "@/db/event-automation";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  deleteScheduledAutomation,
  saveScheduledAutomation,
} from "@/automations/schedules/tasks";
import { editScheduledAutomation } from "@/automations/schedules/edit";
import {
  weekdaySchema,
  type ScheduleIntent,
} from "@/automations/schedules/schedule-intent";
import type { ScheduledAutomation } from "@/db/scheduled-automation";
import { createAutomation, requireAutomationCreator } from "./create";
import type { Viewer } from "@/operations/viewer";
import { automationModelIdSchema } from "./model-ids";
import { automationRevision, requireAutomationRevision } from "./revision";
import {
  resolveViewerTaskCandidate,
  ViewerTaskNotFoundError,
  type TaskCandidate,
} from "./read";
import { resolveToolDestination } from "./tool-destination";
import {
  automationDefinition,
  readAutomationVersion,
  sameDefinitionValue,
} from "./versions";

type RestoredValues = {
  title: string | undefined;
  schedule?: ScheduledAutomation["schedule"];
};

type OwnedAutomation =
  | { kind: "scheduled"; task: ScheduledAutomation }
  | { kind: "event"; task: StoredEventAutomation };

async function requireEditableAutomation(
  app: Pick<BaseContext, "sql">,
  user: Viewer,
  id: string,
): Promise<TaskCandidate> {
  const candidate = await resolveViewerTaskCandidate(app, user, id);
  if (!candidate) throw new ViewerTaskNotFoundError();
  return candidate;
}

export function automationEditor(
  viewer: Viewer,
  automation: TaskCandidate,
): EventAutomation["createdBy"] | undefined {
  if (automation.ownedByViewer) return automation.task.createdBy;
  const { destination } = automation.task;
  const identity = viewer.identities.find(
    (candidate) =>
      candidate.provider === destination.platform &&
      candidate.providerTenantId === destination.teamId,
  );
  if (!identity) return undefined;
  const editor: EventAutomation["createdBy"] = {
    slackUserId: identity.providerSubjectId,
  };
  if (identity.displayName) editor.fullName = identity.displayName;
  if (identity.handle) editor.userName = identity.handle;
  return editor;
}

function editView(
  automation: OwnedAutomation,
  ownedByViewer: boolean,
): AutomationEdit {
  const { task } = automation;
  const common = {
    ownedByViewer,
    id: task.id,
    revision: automationRevision(task),
    title: task.title ?? null,
    task: task.task,
    credentialMode: task.credentialMode,
    modelId: task.modelId ?? null,
    outcomes: task.outcomes,
    destination: task.destination,
    createdBy: task.createdBy,
  };
  if (automation.kind === "scheduled") {
    const status = automation.task.status;
    if (status === "deleted") throw new ViewerTaskNotFoundError();
    return {
      ...common,
      kind: "scheduled",
      status,
      schedule: automation.task.schedule,
      nextRunAtMs: automation.task.nextRunAtMs,
    };
  }
  return {
    ...common,
    kind: "event",
    status:
      automation.task.status === "deleted" ? "active" : automation.task.status,
    trigger: automation.task.trigger,
  };
}

export async function createViewerAutomation(
  app: Pick<BaseContext, "config" | "paths" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog" | "plugins"> &
    GatewayProvidersContext &
    SkillsContext &
    SlackWorkspaceContext,
  user: User,
  input: AutomationCreate,
): Promise<AutomationEdit> {
  const { destination, visibility } = await resolveToolDestination(
    app,
    {},
    { viewer: user },
    input.destination,
  );
  const creator = requireAutomationCreator(
    user.identities,
    destination,
    input.kind,
    {},
  );
  requireAutomationTaskText(input.task, { creator: creator.createdBy });
  await requireAutomationSkill(app, input.task, undefined);
  const created = await createAutomation(app, {
    creator,
    destination,
    visibility,
    operationKey: `api:${input.idempotencyKey}`,
    task: input.task,
    trigger:
      input.kind === "scheduled"
        ? { type: "schedule", schedule: input.schedule! }
        : {
            type: "event",
            trigger: requireEventAutomationTrigger(
              buildEventCatalog(app),
              slackChannelMessageTrigger(input.trigger!, destination.channelId),
              { inputKeys: false },
            ),
          },
    credentialMode: input.credentialMode ?? "system",
    modelId: input.modelId,
    outcomes: input.outcomes,
    title: input.title,
    titleCost: { owner: "none" },
    titleModelId: app.config.bot.fastModelId,
    userId: user.id,
    nowMs: Date.now(),
  });
  return editView(created, true);
}

export async function readViewerAutomationEdit(
  app: Pick<BaseContext, "sql">,
  user: User,
  id: string,
): Promise<AutomationEdit> {
  const automation = await requireEditableAutomation(app, user, id);
  return editView(automation, automation.ownedByViewer);
}

export async function updateViewerAutomation(
  app: Pick<BaseContext, "config" | "sql" | "paths"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SkillsContext &
    SlackWorkspaceContext,
  user: User,
  id: string,
  input: AutomationUpdate,
): Promise<AutomationEdit> {
  const current = await requireEditableAutomation(app, user, id);
  if (input.kind !== current.kind)
    throw new AutomationEditError("The trigger type cannot change.", "kind");
  requireAutomationRevision(current.task, input.revision);
  if (input.task) {
    requireAutomationTaskText(input.task, {
      creator: current.task.createdBy,
      requester: automationEditor(user, current),
      current: current.task.task,
    });
  }
  return saveViewerEdit(app, user, current, input);
}

async function saveViewerEdit(
  app: Pick<BaseContext, "config" | "sql" | "paths"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SkillsContext &
    SlackWorkspaceContext,
  user: Viewer,
  current: TaskCandidate,
  input: AutomationUpdate,
  restored?: RestoredValues,
): Promise<AutomationEdit> {
  const isCreator = current.ownedByViewer;
  const editedBy = automationEditor(user, current);
  if (input.kind === "scheduled" && current.kind === "scheduled") {
    const next = await editScheduledAutomation(
      app,
      current.task,
      input,
      isCreator,
      Date.now(),
    );
    const task = await saveScheduledAutomation(
      app,
      app.sql.db(),
      restored ? { ...next, ...restored } : next,
      input.revision,
      editedBy,
    );
    return editView({ kind: "scheduled", task }, isCreator);
  }
  if (input.kind === "event" && current.kind === "event") {
    const next = await editEventAutomation(
      app,
      current.task,
      input,
      isCreator,
      buildEventCatalog(app),
      { inputKeys: false },
    );
    const task = await saveEventAutomation(
      app,
      app.sql.db(),
      restored ? { ...next, title: restored.title } : next,
      input.revision,
      editedBy,
    );
    if (!task) throw new ViewerTaskNotFoundError();
    return editView({ kind: "event", task }, isCreator);
  }
  throw new ViewerTaskNotFoundError();
}

function scheduleIntent(
  schedule: ScheduledAutomation["schedule"],
): ScheduleIntent {
  const recurrence = schedule.recurrence;
  if (schedule.kind !== "recurring" || !recurrence) {
    throw new AutomationEditError(
      "A one-time Schedule cannot be restored. Set a new time in the editor.",
      "schedule",
    );
  }
  return {
    kind: "recurring",
    frequency: recurrence.frequency,
    interval: recurrence.interval,
    time: `${String(recurrence.time.hour).padStart(2, "0")}:${String(recurrence.time.minute).padStart(2, "0")}`,
    weekdays: recurrence.weekdays?.map((day) => weekdaySchema.options[day]!),
    dayOfMonth: recurrence.dayOfMonth,
    month: recurrence.month,
    startDate: recurrence.startDate,
    timezone: schedule.timezone,
  };
}

function restorableModelId(
  modelId: string | undefined,
): AutomationEditFields["modelId"] {
  if (modelId === undefined) return null;
  const offered = automationModelIdSchema.safeParse(modelId);
  if (!offered.success) {
    throw new AutomationEditError(
      `This version uses ${modelId}, which is no longer offered. Choose a model in the editor.`,
      "modelId",
    );
  }
  return offered.data;
}

async function restorableOutcomes(
  app: SlackWorkspaceContext,
  current: TaskCandidate,
  outcomes: TaskOutcome[],
): Promise<NonNullable<AutomationEditFields["outcomes"]>> {
  const { task } = current;
  let creatorDm: TaskOutcome["destination"] | undefined;
  const restored: NonNullable<AutomationEditFields["outcomes"]> = [];
  for (const outcome of outcomes) {
    if (sameDefinitionValue(outcome.destination, task.destination)) {
      restored.push({
        action: outcome.action,
        destination: "current_conversation",
      });
      continue;
    }
    if (!task.outcomes.some((stored) => sameDefinitionValue(stored, outcome))) {
      creatorDm ??= (
        await resolveTaskOutcomes(
          app,
          [{ action: "send_message", destination: "task_creator" }],
          task.destination,
          task.createdBy.slackUserId,
        )
      )[0]!.destination;
      if (sameDefinitionValue(outcome.destination, creatorDm)) {
        restored.push({ action: outcome.action, destination: "task_creator" });
        continue;
      }
    }
    restored.push(outcome);
  }
  return restored;
}

export async function activateViewerAutomationVersion(
  app: Pick<BaseContext, "config" | "sql" | "paths"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SkillsContext &
    SlackWorkspaceContext,
  user: Viewer,
  id: string,
  input: { version: number; revision: string },
): Promise<AutomationEdit> {
  const current = await requireEditableAutomation(app, user, id);
  requireAutomationRevision(current.task, input.revision);
  const saved = await readAutomationVersion(app.sql.db(), id, input.version);
  if (!saved)
    throw new AutomationEditError("This version does not exist.", "version");
  const { definition } = saved;
  if (sameDefinitionValue(definition, automationDefinition(current.task)))
    return editView(current, current.ownedByViewer);
  if (!sameDefinitionValue(definition.destination, current.task.destination)) {
    throw new AutomationEditError(
      "This version delivers to another Destination. Move the automation from Slack instead.",
      "destination",
    );
  }
  const fields: AutomationEditFields = {};
  if (!sameDefinitionValue(definition.task, current.task.task))
    fields.task = definition.task;
  if (definition.credentialMode !== current.task.credentialMode)
    fields.credentialMode = definition.credentialMode;
  if (definition.modelId !== current.task.modelId)
    fields.modelId = restorableModelId(definition.modelId);
  if (!sameDefinitionValue(definition.outcomes, current.task.outcomes))
    fields.outcomes = await restorableOutcomes(
      app,
      current,
      definition.outcomes,
    );
  const title = definition.title ?? undefined;
  if (saved.kind === "scheduled" && current.kind === "scheduled") {
    const update: AutomationUpdate = {
      kind: "scheduled",
      revision: input.revision,
      ...fields,
    };
    const restored: RestoredValues = { title };
    const { schedule } = saved.definition;
    if (!sameDefinitionValue(schedule, current.task.schedule)) {
      update.schedule = scheduleIntent(schedule);
      restored.schedule = schedule;
    }
    return saveViewerEdit(app, user, current, update, restored);
  }
  if (saved.kind === "event" && current.kind === "event") {
    const update: AutomationUpdate = {
      kind: "event",
      revision: input.revision,
      ...fields,
    };
    if (!sameDefinitionValue(saved.definition.trigger, current.task.trigger))
      update.trigger = saved.definition.trigger;
    return saveViewerEdit(app, user, current, update, { title });
  }
  throw new ViewerTaskNotFoundError();
}

export async function changeViewerAutomationLifecycle(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  user: User,
  id: string,
  input: { action: "pause" | "resume"; revision: string },
): Promise<AutomationEdit> {
  const next = await changeAutomationLifecycle(
    app,
    await requireEditableAutomation(app, user, id),
    input,
  );
  return editView(next, next.ownedByViewer);
}

export async function changeAutomationLifecycle(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  current: TaskCandidate,
  input: { action: "pause" | "resume"; revision: string },
): Promise<TaskCandidate> {
  requireAutomationRevision(current.task, input.revision);
  const status = current.task.status;
  const ownedByViewer = current.ownedByViewer;
  if (status === "completed")
    throw new AutomationEditError("Completed Automations cannot be restarted.");
  if (input.action === "pause" && status === "paused") return current;
  if (input.action === "resume") {
    if (status !== "paused" && status !== "blocked")
      throw new AutomationEditError(
        "Only paused or blocked Automations can be resumed.",
      );
    requireCredentialStart(current.task, ownedByViewer);
  }
  if (current.kind === "event") {
    const task = await setEventAutomationStatus(
      app,
      app.sql.db(),
      current.task.id,
      input.action === "pause" ? "paused" : "active",
      input.revision,
    );
    return { kind: "event", task, ownedByViewer };
  }
  const nowMs = Date.now();
  const next = { ...current.task, updatedAtMs: nowMs, runNowAtMs: undefined };
  if (input.action === "pause") {
    next.status = "paused";
    if (status === "blocked")
      next.statusReason ??=
        "A requirement blocked this Automation. Inspect its executions before resuming.";
  } else {
    next.status =
      status === "paused" && next.statusReason ? "blocked" : "active";
    if (next.status === "active") {
      next.nextRunAtMs = next.schedule.recurrence
        ? getFirstRunAtMs({
            afterMs: nowMs,
            recurrence: next.schedule.recurrence,
            timezone: next.schedule.timezone,
          })
        : next.nextRunAtMs;
      if (!next.nextRunAtMs || next.nextRunAtMs <= nowMs) {
        throw new AutomationEditError(
          "This Schedule has no future occurrence. Set a future Schedule before resuming.",
          "schedule",
        );
      }
      next.statusReason = undefined;
    }
  }
  const task = await saveScheduledAutomation(
    app,
    app.sql.db(),
    next,
    input.revision,
  );
  return { kind: "scheduled", task, ownedByViewer };
}

export async function runAutomationNow(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  current: TaskCandidate,
): Promise<TaskCandidate> {
  if (current.kind !== "scheduled") {
    throw new AutomationEditError(
      "Only scheduled automations can run now. Event automations run when a matching event arrives.",
    );
  }
  const { task, ownedByViewer } = current;
  if (task.status !== "active") {
    throw new AutomationEditError(
      "Scheduled automation must be active before it can be run now.",
    );
  }
  requireCredentialStart(task, ownedByViewer);
  const nowMs = Date.now();
  const next = { ...task, updatedAtMs: nowMs, runNowAtMs: nowMs };
  return {
    kind: "scheduled",
    ownedByViewer,
    task: await saveScheduledAutomation(
      app,
      app.sql.db(),
      next,
      automationRevision(task),
    ),
  };
}

export async function runViewerAutomationNow(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  user: Viewer,
  id: string,
): Promise<AutomationEdit> {
  const next = await runAutomationNow(
    app,
    await requireEditableAutomation(app, user, id),
  );
  return editView(next, next.ownedByViewer);
}

export async function takeViewerAutomationAlertStep(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  user: User,
  id: string,
  step: "pause" | "run",
): Promise<void> {
  const current = await requireEditableAutomation(app, user, id);
  if (step === "run") {
    await runAutomationNow(app, current);
    return;
  }
  await changeAutomationLifecycle(app, current, {
    action: "pause",
    revision: automationRevision(current.task),
  });
}

export async function deleteViewerTask(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  user: Viewer,
  id: string,
): Promise<void> {
  if (
    !(await deleteAutomation(
      app,
      await requireEditableAutomation(app, user, id),
    ))
  )
    throw new ViewerTaskNotFoundError();
}

async function deleteAutomation(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  current: TaskCandidate,
): Promise<TaskCandidate | undefined> {
  return await app.sql.db().transaction(async (tx) => {
    const dismissItems = () =>
      dismissOpenInboxItems(tx, {
        automationId: current.task.id,
        nowMs: Date.now(),
        reason: "Automation deleted",
      });
    if (current.kind === "event") {
      const task = await deleteEventAutomation(app, tx, current.task.id);
      if (!task) return undefined;
      await dismissItems();
      return { ...current, task };
    }
    const task = await deleteScheduledAutomation(app, tx, current.task.id);
    if (!task) return undefined;
    await dismissItems();
    return { ...current, task };
  });
}
