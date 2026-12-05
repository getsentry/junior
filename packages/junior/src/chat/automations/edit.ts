/**
 * Web edits and lifecycle actions. Anyone who can read an Automation can
 * manage it. Creator credential rules still apply.
 */
import type { AppContext } from "@/app/context-types";
import { getFirstRunAtMs } from "@/chat/scheduled-automations/cadence";
import {
  AutomationEditError,
  requireAutomationSkill,
  requireCredentialStart,
} from "./edit-rules";
import { requireAutomationTaskText } from "./instruction-references";
import type { AutomationCreate } from "./create-schema";
import type { AutomationEditFields } from "./edit-schema";
import type { TaskOutcome, User } from "@sentry/junior-plugin-api";
import type { AutomationEdit, AutomationUpdate } from "@/api/schema/automation";
import { dismissOpenInboxItems } from "@/chat/inbox-items/store";
import { resolveTaskOutcomes } from "@/chat/task-outcomes";
import {
  deleteEventAutomation,
  saveEventAutomation,
  setEventAutomationStatus,
  type StoredEventAutomation,
} from "@/chat/event-automations/store";
import { editEventAutomation } from "@/chat/event-automations/edit";
import { requireEventAutomationTrigger } from "@/chat/event-automations/tool-support";
import { slackChannelMessageTrigger } from "@/chat/slack/channel-message-events";
import type { EventAutomation } from "@/chat/event-automations/types";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  deleteScheduledAutomation,
  saveScheduledAutomation,
} from "@/chat/scheduled-automations/tasks";
import { editScheduledAutomation } from "@/chat/scheduled-automations/edit";
import {
  weekdaySchema,
  type ScheduleIntent,
} from "@/chat/scheduled-automations/schedule-intent";
import type { ScheduledAutomation } from "@/chat/scheduled-automations/types";
import { createAutomation, requireAutomationCreator } from "./create";
import type { AutomationViewer } from "./creator";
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

/** Creators and public Destination readers can manage. Others get not found. */
async function requireEditableAutomation(
  app: Pick<AppContext, "sql">,
  user: AutomationViewer,
  id: string,
): Promise<TaskCandidate> {
  const candidate = await resolveViewerTaskCandidate(app, user, id);
  if (!candidate) throw new ViewerTaskNotFoundError();
  return candidate;
}

/**
 * Return the editor that a new version names: the creator, or the viewer's
 * account for the Destination provider and workspace.
 */
export function automationEditor(
  viewer: AutomationViewer,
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

/**
 * Create an Automation for an API request. The viewer is its creator, and it
 * delivers to the public Slack channel that the request names.
 */
export async function createViewerAutomation(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "gatewayProviderCopies"
    | "paths"
    | "plugins"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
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
    // Keeps API keys apart from the tool-call IDs of the agent tool.
    operationKey: `api:${input.idempotencyKey}`,
    task: input.task,
    // The schema requires the field of the kind.
    trigger:
      input.kind === "scheduled"
        ? { type: "schedule", schedule: input.schedule! }
        : {
            type: "event",
            trigger: requireEventAutomationTrigger(
              buildEventCatalog(app),
              slackChannelMessageTrigger(input.trigger!, destination.channelId),
              // API requests send filters as their plugin declares them.
              { inputKeys: false },
            ),
          },
    credentialMode: input.credentialMode ?? "system",
    outcomes: input.outcomes,
    title: input.title,
    // An API request has no Conversation to pay for a generated title, so
    // its cost stays on the span.
    titleCost: { owner: "none" },
    titleModelId: app.config.bot.fastModelId,
    userId: user.id,
    nowMs: Date.now(),
  });
  return editView(created, true);
}

/** Load exact editable values by ID, independent of list filters. */
export async function readViewerAutomationEdit(
  app: Pick<AppContext, "sql">,
  user: User,
  id: string,
): Promise<AutomationEdit> {
  const automation = await requireEditableAutomation(app, user, id);
  return editView(automation, automation.ownedByViewer);
}

/** Save a partial edit against the read revision, without dispatching work. */
export async function updateViewerAutomation(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "plugins" | "skillDiscovery" | "sql"
  >,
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

/** `restored` carries version values that edit input cannot express, such as a cleared title. */
async function saveViewerEdit(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "plugins" | "skillDiscovery" | "sql"
  >,
  user: AutomationViewer,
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
      // Dashboard edits send filters as their plugin declares them.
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
  // A one-off version does not keep its run time, so it cannot be replayed.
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

/**
 * Turn saved outcomes back into edit input. Messages to the Automation
 * Destination or the creator DM are always allowed again. Other stored
 * Destinations must still be on the Automation.
 */
async function restorableOutcomes(
  app: Pick<AppContext, "config">,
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

/**
 * Make a saved version active. This saves its definition as a new version
 * through the same edit rules, so history is never rewritten.
 */
export async function activateViewerAutomationVersion(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "plugins" | "skillDiscovery" | "sql"
  >,
  user: AutomationViewer,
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
      // Compile the Schedule for its next run, then keep its saved text.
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

/** Pause or resume future triggers from the dashboard. */
export async function changeViewerAutomationLifecycle(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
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

/**
 * Pause or resume future triggers. Already-claimed work can finish. A
 * non-creator cannot resume work that uses creator credentials.
 */
export async function changeAutomationLifecycle(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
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
    // A pause must not erase an unresolved block. Resume blocked work explicitly.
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

/**
 * Queue an active scheduled Automation to run as soon as possible, without
 * changing its schedule. The run-now tool and an alert's Run again use it.
 * Event Automations run only when a matching event arrives.
 */
export async function runAutomationNow(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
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

/** Queue one scheduled Automation that the viewer can manage to run now. */
export async function runViewerAutomationNow(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  user: AutomationViewer,
  id: string,
): Promise<AutomationEdit> {
  const next = await runAutomationNow(
    app,
    await requireEditableAutomation(app, user, id),
  );
  return editView(next, next.ownedByViewer);
}

/**
 * Take the step that a person picked on an Automation alert: Run again or
 * Pause. The person must be able to manage the Automation.
 */
export async function takeViewerAutomationAlertStep(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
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

/** Delete one Automation from the dashboard. */
export async function deleteViewerTask(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  user: AutomationViewer,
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

/**
 * Delete one Automation that the caller may manage. The row stays for
 * history. No run can act on its open Inbox items after the delete, so the
 * same transaction dismisses them. Returns undefined when it was already
 * deleted.
 */
export async function deleteAutomation(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  current: TaskCandidate,
): Promise<TaskCandidate | undefined> {
  return await app.sql.db().transaction(async (tx) => {
    // The delete takes the lock of the Automation. It holds until this
    // transaction ends, so the dismiss runs under it.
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
