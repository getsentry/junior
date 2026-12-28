import { scheduleIntentSchema } from "@/automations/schedules/schedule-intent";
import { scheduledAutomationSchema } from "@/db/scheduled-automation";
import {
  eventAutomationPrincipalSchema,
  eventAutomationSchema,
  eventAutomationTriggerSchema,
} from "@/db/event-automation";
import { automationKindEditSchema } from "@/automations/edit-schema";
import {
  eventMatchFieldsSchema,
  eventReachSchema,
  pluginEventTypeSchema,
  taskOutcomeSchema,
  type EventTriggerDescription,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { nextCursorSchema } from "../operations/schema/page";
import {
  automationSkillNameSchema,
  automationTaskSchema,
} from "@/db/automation-task";
import { actorIdentitySchema } from "@/chat/identities/schema/actor-identity";

const automationDestinationSchema = z
  .object({
    channelId: z.string().min(1),
    label: z.string().min(1),
    teamId: z.string().min(1),
    visibility: z.enum(["private", "public"]),
  })
  .strict();

export const automationRunWindowsSchema = z
  .object({
    1: z.number().int().nonnegative(),
    7: z.number().int().nonnegative(),
    30: z.number().int().nonnegative(),
    90: z.number().int().nonnegative(),
  })
  .strict();

export const automationCostWindowsSchema = z
  .object({
    1: z.number().finite().nonnegative(),
    7: z.number().finite().nonnegative(),
    30: z.number().finite().nonnegative(),
    90: z.number().finite().nonnegative(),
  })
  .strict();

export const AUTOMATION_RECENT_RUN_LIMIT = 20;

const automationSummaryBaseSchema = z.object({
  costUsd: automationCostWindowsSchema,
  credentialMode: z.enum(["creator", "system"]),
  createdAt: z.string().datetime(),
  createdBy: z.string().min(1),
  createdByAvatarUrl: z.string().optional(),
  createdByEmail: z.string().trim().email().optional(),
  destination: automationDestinationSchema,
  id: z.string().min(1),
  task: automationTaskSchema,
  mentions: z.array(actorIdentitySchema).optional(),
  lastThreadId: z.string().min(1).optional(),
  lastRunAt: z.string().datetime().optional(),
  lastRunStatus: z.enum(["blocked", "completed", "failed"]).optional(),
  modelId: z.string().min(1).optional(),
  ownedByViewer: z.boolean(),
  recentRuns: z
    .array(
      z
        .object({
          durationMs: z.number().finite().nonnegative().optional(),
          executedAt: z.string().datetime(),
          status: z.enum(["blocked", "completed", "failed"]),
        })
        .strict(),
    )
    .max(AUTOMATION_RECENT_RUN_LIMIT),
  runs: automationRunWindowsSchema,
  outcomes: z.array(taskOutcomeSchema).max(5),
  title: z.string().min(1),
  totalCostUsd: z.number().finite().nonnegative(),
  totalRuns: z.number().int().nonnegative(),
});

export const scheduledAutomationSummarySchema = automationSummaryBaseSchema
  .extend({
    kind: z.literal("scheduled"),
    nextRunAt: z.string().datetime().optional(),
    schedule: z.string().min(1),
    timezone: z.string().min(1),
    statusReason: z.string().optional(),
    status: z.enum(["active", "blocked", "paused", "completed"]),
  })
  .strict();

export const eventTriggerDescriptionSchema = z
  .object({
    events: z.array(z.string().min(1)).min(1),
    filters: z.array(z.string().min(1)),
    exclude: z.array(z.string().min(1)),
    problems: z.array(z.string().min(1)),
  })
  .strict() satisfies z.ZodType<EventTriggerDescription>;

export const eventAutomationSummarySchema = automationSummaryBaseSchema
  .extend({
    trigger: eventTriggerDescriptionSchema,
    kind: z.literal("event"),
    resource: z.string().min(1),
    source: z.string().min(1),
    statusReason: z.string().optional(),
    status: z.enum(["active", "blocked", "paused"]),
  })
  .strict();

export const automationSummarySchema = z.discriminatedUnion("kind", [
  scheduledAutomationSummarySchema,
  eventAutomationSummarySchema,
]);

const AUTOMATION_TOTAL_FIELDS = {
  costUsd: true,
  runs: true,
  totalCostUsd: true,
  totalRuns: true,
} as const;

export const automationListItemSchema = z.discriminatedUnion("kind", [
  scheduledAutomationSummarySchema.omit(AUTOMATION_TOTAL_FIELDS),
  eventAutomationSummarySchema.omit(AUTOMATION_TOTAL_FIELDS),
]);

export const automationMetricBucketSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/);

export const automationListQuerySchema = z
  .object({
    q: z.string().trim().max(200).optional(),
    scope: z.enum(["all", "mine", "public", "attention"]).default("all"),
    type: z.enum(["all", "scheduled", "event"]).default("all"),
    state: z
      .enum(["all", "active", "blocked", "paused", "completed", "unavailable"])
      .default("all"),
    creator: z.string().max(300).optional(),
    owner: z.literal("me").optional(),
    destination: z.string().max(300).optional(),
    skill: automationSkillNameSchema.optional(),
    sort: z.enum(["newest", "oldest", "title", "activity"]).default("newest"),
    cursor: z.string().min(1).max(1_000).optional(),
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

const automationFilterOptionSchema = z
  .object({
    value: z.string(),
    label: z.string(),
  })
  .strict();

export const automationListSchema = z
  .object({
    automations: z.array(automationListItemSchema),
    nextCursor: z.string().min(1).optional(),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    counts: z
      .object({
        all: z.number().int().nonnegative(),
        mine: z.number().int().nonnegative(),
        public: z.number().int().nonnegative(),
        private: z.number().int().nonnegative(),
      })
      .strict(),
    creators: z.array(automationFilterOptionSchema),
    destinations: z.array(automationFilterOptionSchema),
  })
  .strict();

export const automationListPageSchema = automationListSchema.partial({
  total: true,
  counts: true,
  creators: true,
  destinations: true,
});

export const automationParamsSchema = z
  .object({
    id: z.string().min(1),
  })
  .strict();

export const automationExecutionStatusSchema = z.enum([
  "blocked",
  "completed",
  "failed",
]);

export const automationExecutionSchema = z
  .object({
    automationVersion: z.number().int().positive().optional(),
    threadId: z.string().min(1).optional(),
    costUsd: z.number().finite().nonnegative().optional(),
    credentialMode: z.enum(["creator", "system"]).optional(),
    durationMs: z.number().finite().nonnegative().optional(),
    error: z.string().min(1).optional(),
    executedAt: z.string().datetime(),
    executionId: z.string().min(1),
    scheduledFor: z.string().datetime().optional(),
    startedAt: z.string().datetime().optional(),
    status: automationExecutionStatusSchema,
    title: z.string().min(1).optional(),
    totalTokens: z.number().int().nonnegative().optional(),
  })
  .strict();

export const automationExecutionStatusDaySchema = z
  .object({
    blocked: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    costUsd: z.number().finite().nonnegative(),
    date: automationMetricBucketSchema,
    failed: z.number().int().nonnegative(),
  })
  .strict();

export const automationExecutionListSchema = z
  .object({
    executionDays: z.array(automationExecutionStatusDaySchema),
    executionHours: z.array(automationExecutionStatusDaySchema).optional(),
    executionSixHours: z.array(automationExecutionStatusDaySchema).optional(),
    executions: z.array(automationExecutionSchema),
    truncated: z.boolean(),
  })
  .strict();

export const automationRunHistorySchema = z
  .object({
    runs: z.array(automationExecutionSchema),
    nextCursor: nextCursorSchema,
  })
  .strict();

export const automationRunCursorSchema = z
  .object({
    executedAtMs: z.number().int(),
    executionId: z.string().min(1),
  })
  .strict();

export const automationRunSchema = automationExecutionSchema
  .extend({
    kind: z.enum(["scheduled", "event"]),
    automationId: z.string().min(1),
    automationTitle: z.string().min(1),
  })
  .strict();

export const automationRunListSchema = z
  .object({
    runs: z.array(automationRunSchema),
    truncated: z.boolean(),
  })
  .strict();

const automationDefinitionFields = {
  title: z.string().nullable(),
  task: automationTaskSchema,
};

const automationVersionFields = {
  version: z.number().int().positive(),
  createdAt: z.string().datetime(),
  editedBy: eventAutomationPrincipalSchema.nullable(),
};

const scheduledAutomationVersionSchema = z
  .object({
    ...automationVersionFields,
    kind: z.literal("scheduled"),
    definition: scheduledAutomationSchema
      .pick({
        credentialMode: true,
        destination: true,
        modelId: true,
        outcomes: true,
        schedule: true,
      })
      .extend(automationDefinitionFields)
      .strict(),
  })
  .strict();

const eventAutomationVersionSchema = z
  .object({
    ...automationVersionFields,
    kind: z.literal("event"),
    definition: eventAutomationSchema
      .pick({
        credentialMode: true,
        destination: true,
        modelId: true,
        outcomes: true,
        trigger: true,
      })
      .extend(automationDefinitionFields)
      .strict(),
  })
  .strict();

export const automationVersionSchema = z.discriminatedUnion("kind", [
  scheduledAutomationVersionSchema,
  eventAutomationVersionSchema,
]);

export const listedAutomationVersionSchema = z.discriminatedUnion("kind", [
  scheduledAutomationVersionSchema,
  eventAutomationVersionSchema
    .extend({ trigger: eventTriggerDescriptionSchema })
    .strict(),
]);

export const automationVersionListSchema = z
  .object({
    versions: z.array(listedAutomationVersionSchema),
    activeVersion: z.number().int().positive().nullable(),
    truncated: z.boolean(),
  })
  .strict();

export type AutomationVersion = z.output<typeof automationVersionSchema>;
export type ListedAutomationVersion = z.output<
  typeof listedAutomationVersionSchema
>;
export type AutomationVersionList = z.output<
  typeof automationVersionListSchema
>;

export type AutomationExecutionStatusDay = z.output<
  typeof automationExecutionStatusDaySchema
>;
export type AutomationExecution = z.output<typeof automationExecutionSchema>;
export type AutomationExecutionList = z.output<
  typeof automationExecutionListSchema
>;
export type AutomationRun = z.output<typeof automationRunSchema>;
export type AutomationRunList = z.output<typeof automationRunListSchema>;
export type AutomationRunWindows = z.output<typeof automationRunWindowsSchema>;
export type AutomationSummary = z.output<typeof automationSummarySchema>;
export type AutomationListItem = z.output<typeof automationListItemSchema>;
export type AutomationList = z.output<typeof automationListSchema>;
export type AutomationListPage = z.output<typeof automationListPageSchema>;

export type AutomationListQuery = z.output<typeof automationListQuerySchema>;

const automationRevisionSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .describe(
    "settings.revision from getAutomation. The change fails when the settings changed after that read, so read them again first.",
  );

export const automationVersionActivateSchema = z
  .object({ revision: automationRevisionSchema })
  .strict();

export const automationLifecycleSchema = z
  .object({
    action: z
      .enum(["pause", "resume"])
      .describe("pause stops future runs. resume restarts them."),
    revision: automationRevisionSchema,
  })
  .strict();

const automationEditBaseSchema = scheduledAutomationSchema
  .pick({ destination: true, createdBy: true })
  .extend({
    id: z.string().min(1),
    revision: automationRevisionSchema,
    title: z.string().nullable(),
    task: automationTaskSchema,
    credentialMode: z.enum(["system", "creator"]),
    modelId: z.string().min(1).nullable(),
    outcomes: z.array(taskOutcomeSchema).max(5),
    ownedByViewer: z.boolean(),
  });

export const automationEditSchema = z.discriminatedUnion("kind", [
  automationEditBaseSchema
    .merge(scheduledAutomationSchema.pick({ schedule: true }))
    .extend({
      kind: z.literal("scheduled"),
      nextRunAtMs: z.number().optional(),
      status: z.enum(["active", "blocked", "paused", "completed"]),
    })
    .strict(),
  automationEditBaseSchema
    .extend({
      kind: z.literal("event"),
      trigger: eventAutomationTriggerSchema,
      status: z.enum(["active", "blocked", "paused"]),
    })
    .strict(),
]);

export const automationUpdateSchema = automationKindEditSchema.safeExtend({
  revision: automationRevisionSchema,
});

export const automationEditErrorSchema = z
  .object({
    error: z.string(),
    code: z.enum(["invalid_edit", "conflict", "not_found"]),
    fields: z.record(z.string(), z.array(z.string())).optional(),
  })
  .strict();

export type AutomationEdit = z.output<typeof automationEditSchema>;
export type AutomationUpdate = z.output<typeof automationUpdateSchema>;

export const automationEventCatalogSchema = z
  .object({
    namespaces: z.array(
      z
        .object({
          namespace: z.string(),
          displayName: z.string(),
          events: z.record(z.string(), z.object({ reach: eventReachSchema })),
          anyResourceFields: eventMatchFieldsSchema,
          resourceTypes: z.array(pluginEventTypeSchema),
        })
        .strict(),
    ),
  })
  .strict();
export const automationModelsSchema = z
  .object({
    defaultModelId: z.string().min(1),
    models: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string().min(1),
          inputUsdPerMillionTokens: z.number().nonnegative(),
          outputUsdPerMillionTokens: z.number().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type AutomationModels = z.output<typeof automationModelsSchema>;
export const automationScheduleIntentSchema = scheduleIntentSchema;
export const automationSchedulePreviewSchema = scheduledAutomationSchema
  .pick({ schedule: true })
  .extend({ nextRunAtMs: z.number() })
  .strict();
export type AutomationScheduleIntent = z.output<
  typeof automationScheduleIntentSchema
>;
