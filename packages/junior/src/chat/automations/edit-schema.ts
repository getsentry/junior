import { scheduleIntentSchema } from "@/chat/scheduled-automations/schedule-intent";
import {
  eventAutomationTriggerSchema,
  EVENT_AUTOMATION_IDENTIFIER_MAX_LENGTH,
} from "@/chat/event-automations/types";
import {
  eventMatchSchema,
  eventTypeSchema,
  slackDestinationSchema,
  taskOutcomeSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { taskOutcomeInputSchema } from "@/chat/task-outcomes-schema";
import { automationTaskSchema, automationTaskTextSchema } from "./task";

/** A saved outcome that an edit keeps. It cannot name a new Destination. */
const retainedOutcomeSchema = taskOutcomeSchema.extend({
  destination: slackDestinationSchema.describe(
    "Saved Destination of the message. Copy it from settings.outcomes to keep the message.",
  ),
});

export const automationTitleSchema = z.string().trim().min(1).max(60);

/**
 * Instruction input for agent tools. The run does not see the request, so the
 * instruction names exact targets. It calls the creator "the Automation
 * creator". It names every other person with their mention, also a requester
 * who says "me".
 */
export const automationInstructionToolSchema =
  automationTaskTextSchema.describe(
    'Work to perform when the Automation runs. Say what to do, what to post, and when to post nothing. Do not say where to post: the outcomes set that, a run triggered by a Slack message replies in its thread, and each run ends with one message at most. The run does not see this conversation, so words like "this channel" or "here" will mean nothing then. Where the run reads or changes something, write the exact target, such as a channel mention, a repo, or a link. Keep every person the user means, including "me". Write the creator as "the Automation creator"; each run knows who that is. Write anyone else, including a requester who is not the creator, as their Slack mention, such as <@U123>. Preserve the user\'s scope, targets, and constraints. Do not add permissions or side effects the user did not request.',
  );

/**
 * Context input for agent tools. It follows the same rules as an instruction.
 * Action review reads the stored context, not the skill, so the context also
 * names the scope of the writes a run needs.
 */
export const automationContextToolSchema = automationTaskTextSchema.describe(
  'What a run needs beyond the skill: input values, such as a repo or who to tag; when to post nothing; and the scope of writes. Not the skill steps. Instruction rules apply: no place to post, exact targets, "the Automation creator", others as <@U123>.',
);

export const automationEditFieldsSchema = z.object({
  title: automationTitleSchema
    .optional()
    .describe("New title, up to 60 characters. Omit to keep it."),
  /** Replaces the whole task, so a mode switch drops the other mode's text. */
  task: automationTaskSchema
    .optional()
    .describe(
      "New work for each run: an instruction, or a skill with optional context. It replaces the whole task. Omit to keep it.",
    ),
  credentialMode: z
    .enum(["system", "creator"])
    .optional()
    .describe(
      "creator lets runs use the creator's connected accounts; only the creator can turn it on. system uses the agent's own access. A change by someone else switches it to system.",
    ),
  // A retained outcome can be kept or reordered, but cannot grant a new Destination.
  outcomes: z
    .array(z.union([taskOutcomeInputSchema, retainedOutcomeSchema]))
    .max(5)
    .optional()
    .describe(
      "Messages to send after a run, replacing the saved list. A new message goes to current_conversation (the Destination) or task_creator. An empty list sends nothing.",
    ),
});

export type AutomationEditFields = z.output<typeof automationEditFieldsSchema>;

const scheduleEditSchema = scheduleIntentSchema
  .optional()
  .describe("New schedule. Only for a scheduled Automation.");

/** A whole event trigger, with the descriptions that MCP clients read. */
export const eventTriggerInputSchema = eventAutomationTriggerSchema.safeExtend({
  namespace: z
    .string()
    .min(1)
    .describe("Plugin namespace of the events, such as github."),
  events: z
    .array(eventTypeSchema)
    .min(1)
    .describe("Event types that start a run."),
  label: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe(
      "Short label of what the trigger watches, such as GitHub PR getsentry/junior#123.",
    ),
  match: eventMatchSchema
    .optional()
    .describe(
      "Filters that select events, keyed by the match fields of the namespace. A list matches any one entry.",
    ),
  exclude: eventMatchSchema
    .optional()
    .describe(
      "Filters that skip events that match selects, with the same keys. Any one skips the event.",
    ),
  resourceType: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Resource type of the one resource to run for, such as pull_request. Set it with identifier.",
    ),
  identifier: z
    .string()
    .trim()
    .min(1)
    .max(EVENT_AUTOMATION_IDENTIFIER_MAX_LENGTH)
    .optional()
    .describe(
      "ID of the one resource to run for, such as getsentry/junior#123. Set it with resourceType.",
    ),
});

const eventTriggerEditSchema = eventTriggerInputSchema
  .optional()
  .describe(
    "New event trigger, replacing the saved one with its match and exclude filters. Set resourceType and identifier for one resource, or leave out both for every resource. Only for an event Automation.",
  );

export const scheduledAutomationEditSchema = automationEditFieldsSchema
  .extend({ schedule: scheduleEditSchema })
  .strict();

export const eventAutomationEditSchema = automationEditFieldsSchema
  .extend({ trigger: eventTriggerEditSchema })
  .strict();

/**
 * One partial edit of either kind. `kind` must be the kind of the
 * Automation. One object, not a union, because an MCP tool input must be an
 * object.
 */
export const automationKindEditSchema = automationEditFieldsSchema
  .extend({
    kind: z
      .enum(["scheduled", "event"])
      .describe(
        "The kind of the Automation. A scheduled one takes schedule, an event one takes trigger.",
      ),
    schedule: scheduleEditSchema,
    trigger: eventTriggerEditSchema,
  })
  .strict()
  .superRefine((edit, context) => {
    const other = edit.kind === "scheduled" ? "trigger" : "schedule";
    if (edit[other] === undefined) return;
    context.addIssue({
      code: "custom",
      message:
        edit.kind === "scheduled"
          ? "A scheduled Automation has a schedule, not an event trigger."
          : "An event Automation has an event trigger, not a schedule.",
      path: [other],
    });
  });
