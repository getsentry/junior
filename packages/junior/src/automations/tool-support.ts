import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import {
  ownedObjectAnnotationSchema,
  type AnnotatedObject,
} from "@sentry/junior-plugin-api";
import { createHash } from "node:crypto";
import * as z from "zod";
import {
  compactEventAutomation,
  compactEventAutomationResultSchema,
  eventAutomationToolResult,
  registeredEventAutomationTriggerChangesSchema,
  registeredEventAutomationTriggerSchema,
} from "@/automations/events/tool-support";
import type { EventCatalog } from "@/chat/events/catalog";
import { toolScheduleIntentSchema } from "@/automations/schedules/schedule-intent";
import {
  compactTask,
  compactTaskResultSchema,
  scheduleAutomationToolResult,
} from "@/automations/schedules/tool-support";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import type { AutomationDestination } from "./creator";
import type { TaskCandidate } from "./read";
import {
  automationSkillNameSchema,
  type AutomationTask,
} from "@/db/automation-task";
import type { SkillMetadata } from "@/chat/skill-types";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { automationTaskTextProblems } from "./instruction-references";

const automationResultSchema = z.discriminatedUnion("type", [
  compactTaskResultSchema,
  compactEventAutomationResultSchema,
]);

export const automationToolResultSchema = juniorToolOutputSchema
  .extend({
    automation: automationResultSchema,
    objectCards: z.array(ownedObjectAnnotationSchema),
  })
  .strict();

export const automationSearchResultSchema = juniorToolOutputSchema
  .extend({
    automations: z.array(automationResultSchema),
    truncated: z.boolean(),
  })
  .strict();

const scheduleTriggerSchema = z
  .object({
    type: z.literal("schedule"),
    schedule: toolScheduleIntentSchema.describe(
      "When the automation runs. The scheduler computes the exact next run from this intent and the server clock.",
    ),
  })
  .strict();

export function automationTriggerSchema(catalog: EventCatalog) {
  return z.discriminatedUnion("type", [
    scheduleTriggerSchema,
    registeredEventAutomationTriggerSchema(catalog).extend({
      type: z.literal("event"),
    }),
  ]);
}

export function automationTriggerChangesSchema(catalog: EventCatalog) {
  return z.discriminatedUnion("type", [
    scheduleTriggerSchema,
    registeredEventAutomationTriggerChangesSchema(catalog).extend({
      type: z.literal("event"),
    }),
  ]);
}

export function automationSkillToolSchema(skills: readonly SkillMetadata[]) {
  const names = skills.map((skill) =>
    skill.disableModelInvocation ? `${skill.name} (manual only)` : skill.name,
  );
  return automationSkillNameSchema.describe(
    `Skill each run invokes instead of an instruction. Use it when an installed skill does the work; never name a skill in an instruction. To write one for automations, load design-automation-skill. Manual-only skills work too. Installed skills: ${names.length > 0 ? names.join(", ") : "none"}.`,
  );
}

type TaskToolFields = {
  instruction?: string | undefined;
  skill?: string | undefined;
  context?: string | null | undefined;
};

type TaskTextPeople = Omit<
  Parameters<typeof automationTaskTextProblems>[1],
  "current"
>;

function taskModeProblem(
  current: AutomationTask | undefined,
  { instruction, skill, context }: TaskToolFields,
): string | undefined {
  if (instruction !== undefined && skill !== undefined) {
    return context === undefined
      ? "Set instruction or skill, not both."
      : "Set instruction or skill, not both. Context goes only with a skill: for an instruction, drop skill and context and put everything in the instruction.";
  }
  if (context === undefined) return undefined;
  if (instruction !== undefined) {
    return "Context goes only with a skill. Put everything in the instruction.";
  }
  if (skill === undefined && current?.kind !== "skill") {
    return "Context goes only with a skill. Set skill, or change the instruction instead.";
  }
  return undefined;
}

export function newAutomationTask(
  input: TaskToolFields,
  people: TaskTextPeople,
): AutomationTask {
  const task = editedAutomationTask(undefined, input, people);
  if (!task) throw new ToolInputError("Set instruction or skill.");
  return task;
}

export function editedAutomationTask(
  current: AutomationTask | undefined,
  input: TaskToolFields,
  people: TaskTextPeople,
): AutomationTask | undefined {
  const modeProblem = taskModeProblem(current, input);
  const problems = [
    ...(modeProblem ? [modeProblem] : []),
    ...automationTaskTextProblems(input, { ...people, current }),
  ];
  if (problems.length > 0) throw new ToolInputError(problems.join(" "));
  const { instruction, skill, context } = input;
  if (instruction !== undefined) return { kind: "instruction", instruction };
  const kept = current?.kind === "skill" ? current : undefined;
  const nextSkill = skill ?? kept?.skill;
  if (nextSkill === undefined) return undefined;
  if (skill === undefined && context === undefined) return undefined;
  const nextContext = context === undefined ? kept?.context : context;
  return {
    kind: "skill",
    skill: nextSkill,
    ...(nextContext ? { context: nextContext } : undefined),
  };
}

export type AutomationTriggerInput = z.output<
  ReturnType<typeof automationTriggerSchema>
>;

export type AutomationTriggerChangesInput = z.output<
  ReturnType<typeof automationTriggerChangesSchema>
>;

export function triggerKind(
  trigger: Pick<AutomationTriggerInput, "type">,
): TaskCandidate["kind"] {
  return trigger.type === "schedule" ? "scheduled" : "event";
}

export function compactAutomation(
  app: Pick<BaseContext, "config">,
  candidate: TaskCandidate,
  catalog: EventCatalog,
) {
  return candidate.kind === "scheduled"
    ? compactTask(app, candidate.task, candidate.ownedByViewer)
    : compactEventAutomation(
        app,
        candidate.task,
        catalog,
        candidate.ownedByViewer,
      );
}

export function automationToolResult(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  candidate: TaskCandidate,
  catalog: EventCatalog,
  action: AnnotatedObject["action"],
) {
  return candidate.kind === "scheduled"
    ? scheduleAutomationToolResult(
        app,
        threadId,
        candidate.task,
        candidate.ownedByViewer,
        action,
      )
    : eventAutomationToolResult(
        app,
        threadId,
        candidate.task,
        catalog,
        candidate.ownedByViewer,
        action,
      );
}

export function automationIdForToolCall(args: {
  kind: TaskCandidate["kind"];
  creatorSlackUserId: string;
  destination: AutomationDestination;
  toolCallId: string;
}): string {
  const { destination } = args;
  const key =
    args.kind === "scheduled"
      ? {
          actor: args.creatorSlackUserId,
          channel: destination.channelId,
          operation: args.toolCallId,
          platform: destination.platform,
          team: destination.teamId,
        }
      : {
          actor: args.creatorSlackUserId,
          channel: destination.channelId,
          operation: args.toolCallId,
          team: destination.teamId,
        };
  const digest = createHash("sha256")
    .update(JSON.stringify(key))
    .digest("hex")
    .slice(0, 32);
  return `${args.kind === "scheduled" ? "sched" : "evt"}_${digest}`;
}
