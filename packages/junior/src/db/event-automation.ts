import {
  actorUserIdSchema,
  destinationVisibilitySchema,
  eventMatchSchema,
  eventTypeSchema,
  slackDestinationSchema,
  taskOutcomeSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { automationTaskSchema } from "@/db/automation-task";

export const EVENT_AUTOMATION_IDENTIFIER_MAX_LENGTH = 300;

export const eventAutomationPrincipalSchema = z
  .object({
    slackUserId: actorUserIdSchema,
    fullName: z.string().optional(),
    userName: z.string().optional(),
  })
  .strict();

export const eventAutomationTriggerSchema = z
  .object({
    events: z.array(eventTypeSchema).min(1),
    label: z.string().min(1),
    match: eventMatchSchema.optional(),
    exclude: eventMatchSchema.optional(),
    namespace: z.string().min(1),
    identifier: z
      .string()
      .min(1)
      .max(EVENT_AUTOMATION_IDENTIFIER_MAX_LENGTH)
      .optional(),
    resourceType: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (trigger) =>
      (trigger.identifier === undefined) ===
      (trigger.resourceType === undefined),
    {
      message:
        "Set both a resource type and an identifier, or leave out both to run for every resource.",
      path: ["identifier"],
    },
  );

const eventAutomationDestinationSchema = slackDestinationSchema.omit({
  threadTs: true,
});

const eventAutomationOutcomeSchema = taskOutcomeSchema.extend({
  destination: eventAutomationDestinationSchema,
});

export const eventAutomationSchema = z
  .object({
    id: z.string().min(1),
    createdAtMs: z.number().finite(),
    createdBy: eventAutomationPrincipalSchema,
    creatorIdentityId: z.string().min(1),
    credentialMode: z.enum(["system", "creator"]),
    destination: eventAutomationDestinationSchema,
    destinationVisibility: destinationVisibilitySchema,
    modelId: z.string().min(1).optional(),
    outcomes: z.array(eventAutomationOutcomeSchema).max(5),
    task: automationTaskSchema,
    trigger: eventAutomationTriggerSchema,
  })
  .strict();

export type EventAutomation = z.output<typeof eventAutomationSchema> & {
  title?: string | undefined;
};

export type EventAutomationRecord = Omit<
  EventAutomation,
  "createdAtMs" | "creatorIdentityId" | "id" | "title"
>;

export type EventAutomationStatus = "active" | "blocked" | "paused" | "deleted";
