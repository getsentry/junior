import {
  actorUserIdSchema,
  slackDestinationSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { automationTaskSchema } from "@/db/automation-task";

const scheduledAutomationStatusSchema = z.enum([
  "active",
  "blocked",
  "paused",
  "completed",
  "deleted",
]);
export type ScheduledAutomationStatus = z.output<
  typeof scheduledAutomationStatusSchema
>;
const scheduledAutomationCredentialModeSchema = z.enum(["system", "creator"]);

const scheduledRunStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "blocked",
  "skipped",
]);

const scheduledAutomationPrincipalSchema = z
  .object({
    slackUserId: actorUserIdSchema,
    fullName: z.string().optional(),
    userName: z.string().optional(),
  })
  .strict();

const scheduledAutomationRecurrenceSchema = z
  .object({
    dayOfMonth: z.number().optional(),
    frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
    interval: z.number(),
    month: z.number().optional(),
    startDate: z.string(),
    time: z
      .object({
        hour: z.number(),
        minute: z.number(),
      })
      .strict(),
    weekdays: z.array(z.number()).optional(),
  })
  .strict();

const scheduledAutomationScheduleSchema = z
  .object({
    description: z.string(),
    kind: z.enum(["one_off", "recurring"]),
    recurrence: scheduledAutomationRecurrenceSchema.optional(),
    timezone: z.string(),
  })
  .strict();

const scheduledAutomationExecutionActorSchema = z
  .object({
    platform: z.literal("system"),
    name: z.string(),
  })
  .strict();

const scheduledAutomationDestinationSchema = slackDestinationSchema.omit({
  threadTs: true,
});

const scheduledAutomationOutcomeSchema = z
  .object({
    action: z.literal("send_message"),
    destination: scheduledAutomationDestinationSchema,
  })
  .strict();

export const scheduledAutomationSchema = z
  .object({
    id: z.string(),
    conversationAccess: z
      .object({
        audience: z.enum(["direct", "group", "channel"]),
        visibility: z.enum(["private", "public"]),
      })
      .strict(),
    createdAtMs: z.number(),
    createdBy: scheduledAutomationPrincipalSchema,
    creatorIdentityId: z.string(),
    credentialMode: scheduledAutomationCredentialModeSchema,
    destination: scheduledAutomationDestinationSchema,
    executionActor: scheduledAutomationExecutionActorSchema.optional(),
    lastRunAtMs: z.number().optional(),
    modelId: z.string().min(1).optional(),
    nextRunAtMs: z.number().optional(),
    originalRequest: z.string().optional(),
    runNowAtMs: z.number().optional(),
    schedule: scheduledAutomationScheduleSchema,
    status: scheduledAutomationStatusSchema,
    statusReason: z.string().optional(),
    outcomes: z.array(scheduledAutomationOutcomeSchema).max(5),
    task: automationTaskSchema,
    title: z.string().optional(),
    updatedAtMs: z.number(),
  })
  .strict();

export const scheduledRunSchema = z
  .object({
    id: z.string(),
    attempt: z.number(),
    claimedAtMs: z.number(),
    completedAtMs: z.number().optional(),
    dispatchId: z.string().optional(),
    errorMessage: z.string().optional(),
    resultMessageTs: z.string().optional(),
    scheduledForMs: z.number(),
    startedAtMs: z.number().optional(),
    status: scheduledRunStatusSchema,
    taskId: z.string(),
  })
  .strict();

export type ScheduledAutomation = z.output<typeof scheduledAutomationSchema>;
export type ScheduledRun = z.output<typeof scheduledRunSchema>;
export type ScheduledAutomationRecord = Omit<
  ScheduledAutomation,
  | "createdAtMs"
  | "creatorIdentityId"
  | "id"
  | "nextRunAtMs"
  | "runNowAtMs"
  | "status"
  | "statusReason"
  | "title"
>;
export type ScheduledAutomationPrincipal = ScheduledAutomation["createdBy"];
export type ScheduledAutomationExecutionActor = NonNullable<
  ScheduledAutomation["executionActor"]
>;
export type ScheduledAutomationThreadAccess =
  ScheduledAutomation["conversationAccess"];
export type ScheduledAutomationSchedule = ScheduledAutomation["schedule"];
export type ScheduledAutomationRecurrence = NonNullable<
  ScheduledAutomationSchedule["recurrence"]
>;
export type ScheduledLocalTime = ScheduledAutomationRecurrence["time"];

export const SCHEDULED_AUTOMATION_SYSTEM_ACTOR = Object.freeze({
  platform: "system",
  name: "scheduled-automation",
} satisfies ScheduledAutomationExecutionActor);
