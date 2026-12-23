import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { declaredEventKeys } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  automationEditor,
  changeAutomationLifecycle,
} from "@/automations/edit";
import {
  automationContextToolSchema,
  automationInstructionToolSchema,
  automationTitleSchema,
} from "@/automations/edit-schema";
import {
  automationTaskDescription,
  type AutomationTask,
} from "@/db/automation-task";
import type { TaskCandidate } from "@/automations/read";
import { automationRevision } from "@/automations/revision";
import {
  requireToolAutomation,
  requireToolCaller,
  type AutomationToolCaller,
  type AutomationToolContext,
} from "@/automations/tool-access";
import {
  automationDeliveryTarget,
  automationDestinationParam,
  resolveToolDestination,
  storedAutomationDeliveryTarget,
} from "@/automations/tool-destination";
import {
  automationSkillToolSchema,
  automationToolResult,
  automationToolResultSchema,
  automationTriggerChangesSchema,
  editedAutomationTask,
  triggerKind,
  type AutomationTriggerChangesInput,
} from "@/automations/tool-support";
import { resolveDestinationVisibility } from "@/threads/destination-visibility";
import { sameDestination } from "@/chat/destination";
import { editEventAutomation } from "@/automations/events/edit";
import type { EventAutomation } from "@/db/event-automation";
import { changedEventMatch } from "@/automations/events/tool-support";
import { saveEventAutomation } from "@/automations/events/store";
import type { EventCatalog } from "@/chat/events/catalog";
import type { SkillMetadata } from "@/chat/skill-types";
import { logInfo } from "@/chat/logging";
import { editScheduledAutomation } from "@/automations/schedules/edit";
import { scheduleIntentFromTool } from "@/automations/schedules/schedule-intent";
import { saveScheduledAutomation } from "@/automations/schedules/tasks";
import { scheduledAutomationAttributes } from "@/automations/schedules/telemetry";
import { getThreadAccess } from "@/automations/schedules/tool-support";
import { moveTaskOutcomes, resolveTaskOutcomes } from "@/chat/task-outcomes";
import { taskOutcomeInputSchema } from "@/chat/task-outcomes-schema";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { AUTOMATIONS_TOOL_SOURCE } from "@/automations/tool-source";

type UpdateInput = {
  title?: string;
  instruction?: string;
  skill?: string;
  context?: string | null;
  trigger?: AutomationTriggerChangesInput;
  outcomes?: z.output<typeof taskOutcomeInputSchema>[];
  credential_mode?: "creator" | "system";
  destination?: string;
};

type Editor = ReturnType<typeof automationEditor>;

async function updateScheduled(
  app: Pick<BaseContext, "config" | "paths" | "sql"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog" | "plugins"> &
    SkillsContext &
    SlackWorkspaceContext,
  context: AutomationToolContext,
  caller: AutomationToolCaller,
  current: Extract<TaskCandidate, { kind: "scheduled" }>,
  input: UpdateInput,
  editedTask: AutomationTask | undefined,
  editor: Editor,
): Promise<TaskCandidate> {
  const { task, ownedByViewer: isCreator } = current;
  const target = input.destination
    ? await resolveToolDestination(app, context, caller, input.destination)
    : undefined;
  const destination = target?.destination;
  const moving =
    destination !== undefined &&
    !sameDestination(task.destination, destination);
  if (
    destination &&
    !moving &&
    Object.keys(input).every(
      (key) =>
        key === "destination" ||
        (key === "credential_mode" &&
          input.credential_mode === task.credentialMode),
    )
  ) {
    return current;
  }

  const next = await editScheduledAutomation(
    app,
    task,
    {
      title: input.title,
      task: editedTask,
      schedule:
        input.trigger?.type === "schedule"
          ? scheduleIntentFromTool(input.trigger.schedule)
          : undefined,
      credentialMode: input.credential_mode,
      outcomes: moving ? undefined : input.outcomes,
    },
    isCreator,
    context.now?.() ?? Date.now(),
  );
  if (moving) {
    next.destination = destination;
    next.conversationAccess = getThreadAccess(destination, target?.visibility);
    if (!isCreator) next.credentialMode = "system";
    next.outcomes =
      input.outcomes === undefined
        ? moveTaskOutcomes(task.outcomes, task.destination, destination)
        : await resolveTaskOutcomes(
            app,
            input.outcomes,
            destination,
            task.createdBy.slackUserId,
          );
  }
  const saved = await saveScheduledAutomation(
    app,
    app.sql.db(),
    next,
    automationRevision(task),
    editor,
  );
  if (moving) {
    logInfo(
      "scheduled_automation.move.completed",
      scheduledAutomationAttributes(saved),
    );
  }
  return { ...current, task: saved };
}

async function updateEvent(
  app: Pick<BaseContext, "config" | "paths" | "sql"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog" | "plugins"> &
    SkillsContext &
    SlackWorkspaceContext,
  context: AutomationToolContext,
  caller: AutomationToolCaller,
  current: Extract<TaskCandidate, { kind: "event" }>,
  input: UpdateInput,
  editedTask: AutomationTask | undefined,
  editor: Editor,
  catalog: EventCatalog,
): Promise<TaskCandidate> {
  const { task } = current;
  const target = input.destination
    ? await resolveToolDestination(app, context, caller, input.destination)
    : undefined;
  const moving =
    target !== undefined &&
    !sameDestination(task.destination, target.destination);
  if (target && !moving && Object.keys(input).length === 1) return current;
  const base: EventAutomation = moving
    ? {
        ...task,
        destination: target.destination,
        destinationVisibility:
          target.visibility === "public" ? "public" : "private",
        outcomes: moveTaskOutcomes(
          task.outcomes,
          task.destination,
          target.destination,
        ),
        ...(current.ownedByViewer ? undefined : { credentialMode: "system" }),
      }
    : task;
  const trigger = input.trigger?.type === "event" ? input.trigger : undefined;
  const namespace = trigger?.namespace ?? task.trigger.namespace;
  const sameNamespace = namespace === task.trigger.namespace;
  if (trigger && !sameNamespace && (!trigger.label || !trigger.events)) {
    throw new ToolInputError(
      "A trigger with a new namespace needs label and events too. Set them, or leave out namespace to keep the saved one.",
    );
  }
  const next = await editEventAutomation(
    app,
    base,
    {
      title: input.title,
      task: editedTask,
      trigger: trigger
        ? {
            namespace,
            label: trigger.label ?? task.trigger.label,
            events: trigger.events ?? task.trigger.events,
            ...(sameNamespace
              ? {
                  identifier: task.trigger.identifier,
                  resourceType: task.trigger.resourceType,
                }
              : undefined),
            match: changedEventMatch(
              task.trigger.match,
              sameNamespace,
              trigger.match ? declaredEventKeys(trigger.match) : undefined,
            ),
            exclude: changedEventMatch(
              task.trigger.exclude,
              sameNamespace,
              trigger.exclude ? declaredEventKeys(trigger.exclude) : undefined,
            ),
          }
        : undefined,
      outcomes: input.outcomes,
      credentialMode: input.credential_mode,
    },
    current.ownedByViewer,
    catalog,
  );
  const saved = await saveEventAutomation(
    app,
    app.sql.db(),
    next,
    automationRevision(task),
    editor,
  );
  if (!saved) {
    throw new ToolInputError(
      "Automation was not found: it was deleted. No change to the call can fix this.",
    );
  }
  return { ...current, task: saved };
}

/** @runBuilt updateAutomation */
export function createUpdateAutomationTool(
  app: Pick<BaseContext, "config" | "paths" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog" | "plugins"> &
    ObjectCardsContext &
    SkillsContext &
    SlackWorkspaceContext &
    CoreHooksContext,
  context: AutomationToolContext,
  catalog: EventCatalog,
  skills: readonly SkillMetadata[] = [],
) {
  const trigger = automationTriggerChangesSchema(catalog);
  const skill = automationSkillToolSchema(skills);
  const inputSchema = z
    .object({
      automation_id: z
        .string()
        .min(1)
        .describe(
          "ID of the automation, from searchAutomations or its dashboard URL.",
        ),
      title: automationTitleSchema.optional(),
      instruction: automationInstructionToolSchema
        .nullable()
        .describe(
          `${automationInstructionToolSchema.description} Setting it switches a skill Automation to this instruction and drops its context. Omit or use null to keep the current task.`,
        )
        .optional(),
      skill: skill
        .nullable()
        .describe(
          `${skill.description} Setting it switches an instruction Automation to this skill, or changes the skill and keeps its context. Omit or use null to keep the current task.`,
        )
        .optional(),
      context: automationContextToolSchema
        .nullable()
        .describe(
          `${automationContextToolSchema.description} Only for a skill Automation, or with skill. Use null to remove the context. Omit to keep it.`,
        )
        .optional(),
      trigger: trigger
        .nullable()
        .describe(
          "Trigger changes, of the same type. A schedule replaces the saved one. An event trigger changes only the fields and filters that it names. Omit or use null to keep the trigger.",
        )
        .optional(),
      outcomes: z
        .array(taskOutcomeInputSchema)
        .max(5)
        .nullable()
        .describe(
          "Replacement messages to send after successful work. Use an empty list to send nothing. Omit or use null to leave unchanged.",
        )
        .optional(),
      credential_mode: z
        .enum(["system", "creator"])
        .nullable()
        .describe(
          "Set creator to make the automation creator's credentials available, or system to disable them. Creator always means the automation's createdBy actor, never the current requester. Only that creator may enable creator mode. Omit or null leaves it unchanged.",
        )
        .optional(),
      status: z
        .enum(["active", "paused"])
        .nullable()
        .describe(
          "Set active to resume a paused or blocked automation, or paused to stop it. When it uses its creator's credentials, only the creator can resume it. Omit or use null to leave unchanged.",
        )
        .optional(),
      destination: automationDestinationParam
        .nullable()
        .describe(
          `Where to move the automation. ${automationDestinationParam.description} Omit to keep its destination.`,
        )
        .optional(),
    })
    .strict();
  return zodTool({
    exposure: "deferred",
    source: AUTOMATIONS_TOOL_SOURCE,
    approvalMode: "review",
    guardian: async (input) => {
      const current = await requireToolCaller(context)
        .then((caller) =>
          requireToolAutomation(app, caller, input.automation_id),
        )
        .catch((error: unknown) => {
          if (error instanceof ToolInputError) return undefined;
          throw error;
        });
      if (!input.destination) {
        return current
          ? { target: await storedAutomationDeliveryTarget(app, current.task) }
          : undefined;
      }
      const target = await automationDeliveryTarget(
        app,
        context,
        input.destination,
      );
      const keepsTask =
        !input.instruction && !input.skill && input.context === undefined;
      return current && keepsTask
        ? {
            target,
            summary: `Changes where this Automation posts. Its instruction stays the same: ${automationTaskDescription(current.task.task)}`,
          }
        : { target };
    },
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Update the title, instruction or skill and its context, trigger, outcomes, credential use, or status of a scheduled or event automation. Anyone in the workspace can update anything on an automation in a public channel, including its outcomes and destination. Automations in private channels and DMs can be updated from there or by their creator; only their creator can move them. A non-creator who changes the instruction, skill, context, trigger, outcomes, or destination switches it to system credentials.",
    inputSchema,
    prepareArguments(args) {
      return Object.fromEntries(
        Object.entries(args as Record<string, unknown>).filter(
          ([key, value]) =>
            value !== undefined && (value !== null || key === "context"),
        ),
      ) as z.input<typeof inputSchema>;
    },
    outputSchema: automationToolResultSchema,
    async execute({ automation_id, status: requestedStatus, ...fields }) {
      const input = fields as UpdateInput;
      const status = requestedStatus ?? undefined;
      const caller = await requireToolCaller(context);
      const current = await requireToolAutomation(app, caller, automation_id);
      if (input.trigger && triggerKind(input.trigger) !== current.kind) {
        throw new ToolInputError(
          `This automation runs on ${current.kind === "scheduled" ? "a schedule" : "events"}. The trigger type cannot change. Create a new automation instead.`,
        );
      }
      if (Object.keys(input).length === 0 && status === undefined) {
        throw new ToolInputError(
          "Automation update requires a change. Set status or at least one field to change.",
        );
      }
      if (current.kind === "scheduled" && current.task.status === "completed") {
        throw new ToolInputError(
          "Completed scheduled automations cannot be updated. Create a new automation instead.",
        );
      }
      if (input.destination && !context.destination) {
        throw new ToolInputError(
          "Move an automation from a Slack channel or DM, not from a web conversation.",
        );
      }
      if (
        input.destination &&
        !current.ownedByViewer &&
        (await resolveDestinationVisibility(app, {
          destination: current.task.destination,
        })) !== "public"
      ) {
        throw new ToolInputError(
          "Only the creator can move an automation out of a private channel or DM.",
        );
      }
      const editor = automationEditor(caller.viewer, current);
      const editedTask = editedAutomationTask(current.task.task, input, {
        creator: current.task.createdBy,
        requester: editor,
      });
      let saved = current;
      if (Object.keys(input).length > 0) {
        saved =
          current.kind === "scheduled"
            ? await updateScheduled(
                app,
                context,
                caller,
                current,
                input,
                editedTask,
                editor,
              )
            : await updateEvent(
                app,
                context,
                caller,
                current,
                input,
                editedTask,
                editor,
                catalog,
              );
      }
      if (status !== undefined && status !== saved.task.status) {
        saved = await changeAutomationLifecycle(app, saved, {
          action: status === "paused" ? "pause" : "resume",
          revision: automationRevision(saved.task),
        });
      }
      return automationToolResult(
        app,
        context.threadId,
        saved,
        catalog,
        "changed",
      );
    },
  });
}
