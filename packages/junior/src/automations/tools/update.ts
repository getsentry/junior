import type { AppContext } from "@/app/context-types";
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
import type { AutomationTask } from "@/automations/task";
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
import type { EventAutomation } from "@/automations/events/types";
import { changedEventMatch } from "@/automations/events/tool-support";
import { saveEventAutomation } from "@/automations/events/store";
import type { EventCatalog } from "@/chat/events/catalog";
import type { SkillMetadata } from "@/chat/skills";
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
  /** Null clears the context of a skill. */
  context?: string | null;
  trigger?: AutomationTriggerChangesInput;
  outcomes?: z.output<typeof taskOutcomeInputSchema>[];
  credential_mode?: "creator" | "system";
  destination?: string;
};

type Editor = ReturnType<typeof automationEditor>;

/** Edit and save a scheduled Automation, including a move to a new Destination. */
async function updateScheduled(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "sql"
    | "stores"
  >,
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
  // A move that already landed, with no other change, is a no-op success.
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
      // A move resolves outcomes against the new Destination below.
      outcomes: moving ? undefined : input.outcomes,
    },
    isCreator,
    context.now?.() ?? Date.now(),
  );
  if (moving) {
    next.destination = destination;
    next.conversationAccess = getThreadAccess(destination, target?.visibility);
    // Creator credentials stay with work that the creator approved.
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

/** Edit and save an event Automation. */
async function updateEvent(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "sql"
    | "stores"
  >,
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
  // A move that already landed, with no other change, is a no-op success.
  if (target && !moving && Object.keys(input).length === 1) return current;
  // The edit checks new outcomes and a Slack channel-message trigger against
  // the Destination, so a move sets it first.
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
        // Creator credentials stay with work that the creator approved.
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
      // The tools cannot set an identifier, so a saved one stays. A filter
      // that is left out keeps its saved value. Another namespace starts a
      // new trigger.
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

/**
 * Create the tool that edits, pauses, resumes, or moves one Automation.
 *
 * @runBuilt updateAutomation
 */
export function createUpdateAutomationTool(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "sql"
    | "state"
    | "stores"
  >,
  context: AutomationToolContext,
  catalog: EventCatalog,
  /** Every discovered skill, listed in the skill input. */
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
    // A move gets the same delivery target as a new Automation. Other
    // updates deliver where the stored Automation does. One that the caller
    // cannot reach gets no facts, and the call itself fails.
    guardian: async (input) => {
      if (input.destination) {
        return {
          target: await automationDeliveryTarget(
            app,
            context,
            input.destination,
          ),
        };
      }
      const current = await requireToolCaller(context)
        .then((caller) =>
          requireToolAutomation(app, caller, input.automation_id),
        )
        .catch((error: unknown) => {
          if (error instanceof ToolInputError) return undefined;
          throw error;
        });
      return current
        ? { target: await storedAutomationDeliveryTarget(app, current.task) }
        : undefined;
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
      // Null means omitted, except a null context, which removes it.
      return Object.fromEntries(
        Object.entries(args as Record<string, unknown>).filter(
          ([key, value]) =>
            value !== undefined && (value !== null || key === "context"),
        ),
      ) as z.input<typeof inputSchema>;
    },
    outputSchema: automationToolResultSchema,
    async execute({ automation_id, status: requestedStatus, ...fields }) {
      // prepareArguments removed every null but the context.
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
      // Only a Conversation in Slack can move an Automation.
      if (input.destination && !context.destination) {
        throw new ToolInputError(
          "Move an automation from a Slack channel or DM, not from a web conversation.",
        );
      }
      // Anyone can move a public Automation. A private one stays where its
      // creator put it.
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
      // Setting the current status again changes nothing.
      if (status !== undefined && status !== saved.task.status) {
        saved = await changeAutomationLifecycle(app, saved, {
          action: status === "paused" ? "pause" : "resume",
          revision: automationRevision(saved.task),
        });
      }
      return automationToolResult(
        app,
        context.conversationId,
        saved,
        catalog,
        "changed",
      );
    },
  });
}
