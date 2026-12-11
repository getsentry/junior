import { scheduleIntentSchema } from "@/automations/schedules/schedule-intent";
import { scheduledAutomationSchema } from "@/automations/schedules/types";
import {
  eventAutomationPrincipalSchema,
  eventAutomationSchema,
  eventAutomationTriggerSchema,
} from "@/automations/events/types";
import { automationKindEditSchema } from "@/automations/edit-schema";
import {
  eventMatchFieldsSchema,
  eventReachSchema,
  pluginEventTypeSchema,
  taskOutcomeSchema,
  type EventTriggerDescription,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { nextCursorSchema } from "../api/schema/page";
import {
  automationSkillNameSchema,
  automationTaskSchema,
} from "@/automations/task";
import { actorIdentitySchema } from "../threads/schema/thread";

const automationDestinationSchema = z
  .object({
    channelId: z.string().min(1),
    label: z.string().min(1),
    teamId: z.string().min(1),
    visibility: z.enum(["private", "public"]),
  })
  .strict();

/** Automation run counts for the dashboard range control (24h/7d/30d/90d). */
export const automationRunWindowsSchema = z
  .object({
    1: z.number().int().nonnegative(),
    7: z.number().int().nonnegative(),
    30: z.number().int().nonnegative(),
    90: z.number().int().nonnegative(),
  })
  .strict();

/** Linked Conversation cost in USD for each dashboard range. */
export const automationCostWindowsSchema = z
  .object({
    1: z.number().finite().nonnegative(),
    7: z.number().finite().nonnegative(),
    30: z.number().finite().nonnegative(),
    90: z.number().finite().nonnegative(),
  })
  .strict();

/** Runs each summary carries for the list run strip. */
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
  /** People mentioned in the task text, resolved at read time. */
  mentions: z.array(actorIdentitySchema).optional(),
  lastThreadId: z.string().min(1).optional(),
  /** Deprecated: use `lastThreadId`. */
  lastConversationId: z.string().min(1).optional().meta({ deprecated: true }),
  lastRunAt: z.string().datetime().optional(),
  lastRunStatus: z.enum(["blocked", "completed", "failed"]).optional(),
  ownedByViewer: z.boolean(),
  /** Newest terminal runs, oldest first, so the list can show recent health. */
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
  /** Short display title; falls back from the task when unset. */
  title: z.string().min(1),
  /** Linked Conversation cost of every run, since the Automation was created. */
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

/** An Event trigger in plain words, the same in the dashboard and Slack. */
export const eventTriggerDescriptionSchema = z
  .object({
    events: z.array(z.string().min(1)).min(1),
    filters: z.array(z.string().min(1)),
    exclude: z.array(z.string().min(1)),
    /** Why the trigger cannot work. The trigger is available when empty. */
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

/**
 * Totals that read every run of an Automation. Only the Automation page
 * shows them, so list rows leave them out.
 */
const AUTOMATION_TOTAL_FIELDS = {
  costUsd: true,
  runs: true,
  totalCostUsd: true,
  totalRuns: true,
} as const;

/** One list row: a summary without the totals that read every run. */
export const automationListItemSchema = z.discriminatedUnion("kind", [
  scheduledAutomationSummarySchema.omit(AUTOMATION_TOTAL_FIELDS),
  eventAutomationSummarySchema.omit(AUTOMATION_TOTAL_FIELDS),
]);

/** UTC day (`YYYY-MM-DD`) or hour (`YYYY-MM-DDTHH`) execution bucket key. */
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
    /** Only the viewer's own Automations, inside any scope. */
    owner: z.literal("me").optional(),
    destination: z.string().max(300).optional(),
    /** Only Automations that run this skill. */
    skill: automationSkillNameSchema.optional(),
    /**
     * `activity` lists the latest run or creation first, and pages with
     * `cursor`. The other orders page with `page`.
     */
    sort: z.enum(["newest", "oldest", "title", "activity"]).default("newest"),
    /** `nextCursor` of the page before, with `sort=activity`. */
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
    /** Set when more rows follow `sort=activity`. Pass it as `cursor`. */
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

/**
 * One `sort=activity` page. A page after the first omits the total, counts,
 * and filter options, because the first page already has them.
 */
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
    /** Automation version that the run dispatched, when recorded. */
    automationVersion: z.number().int().positive().optional(),
    threadId: z.string().min(1).optional(),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    /** Estimated model cost for the linked conversation, when known. */
    costUsd: z.number().finite().nonnegative().optional(),
    /** Accounts that the dispatched version could use. */
    credentialMode: z.enum(["creator", "system"]).optional(),
    /** Cumulative conversation runtime in milliseconds, when known. */
    durationMs: z.number().finite().nonnegative().optional(),
    /** Reason that the run failed or was blocked, when recorded. */
    error: z.string().min(1).optional(),
    executedAt: z.string().datetime(),
    executionId: z.string().min(1),
    /** Planned occurrence of a Scheduled automation run. */
    scheduledFor: z.string().datetime().optional(),
    startedAt: z.string().datetime().optional(),
    status: automationExecutionStatusSchema,
    title: z.string().min(1).optional(),
    /** Cumulative conversation token total, when known. */
    totalTokens: z.number().int().nonnegative().optional(),
  })
  .strict();

/** One UTC day/hour of terminal executions for a single automation, stacked by status. */
export const automationExecutionStatusDaySchema = z
  .object({
    blocked: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    /** Linked Conversation cost of the runs in this bucket. */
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

/** A page of the runs of one Automation, newest first. */
export const automationRunHistorySchema = z
  .object({
    runs: z.array(automationExecutionSchema),
    nextCursor: nextCursorSchema,
  })
  .strict();

/** The position after the last run of a page of one Automation's runs. */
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
  /** Null for versions saved by the upgrade, because the editor is unknown. */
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
        outcomes: true,
        trigger: true,
      })
      .extend(automationDefinitionFields)
      .strict(),
  })
  .strict();

/** One saved Automation definition. Newer versions have larger numbers. */
export const automationVersionSchema = z.discriminatedUnion("kind", [
  scheduledAutomationVersionSchema,
  eventAutomationVersionSchema,
]);

/**
 * One version in the version history. An Event version also has its saved
 * trigger in plain words. The definition stays as saved, so it can be made
 * active again.
 */
export const listedAutomationVersionSchema = z.discriminatedUnion("kind", [
  scheduledAutomationVersionSchema,
  eventAutomationVersionSchema
    .extend({ trigger: eventTriggerDescriptionSchema })
    .strict(),
]);

/** Newest versions first. */
export const automationVersionListSchema = z
  .object({
    versions: z.array(listedAutomationVersionSchema),
    /** Newest version that matches the current definition. Null when none match. */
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

/** Make a saved version active. The revision is the edit read revision. */
export const automationVersionActivateSchema = z
  .object({ revision: automationRevisionSchema })
  .strict();

/** Pause and resume do not start work. */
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
    outcomes: z.array(taskOutcomeSchema).max(5),
    /** Creator-only rules apply when false. */
    ownedByViewer: z.boolean(),
  });

/** Edit values for owners and public readers. Read schemas also retain legacy values. */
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

/** One partial edit. It needs the revision of the edit read. */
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

/**
 * Catalog metadata only, one entry for each namespace. Callbacks, guidance,
 * and provider connections stay on the server. `events` gives the reach of
 * each event once, and `anyResourceFields` gives the filters of every
 * resource type, for a trigger with no identifier.
 */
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
export const automationScheduleIntentSchema = scheduleIntentSchema;
export const automationSchedulePreviewSchema = scheduledAutomationSchema
  .pick({ schedule: true })
  .extend({ nextRunAtMs: z.number() })
  .strict();
export type AutomationScheduleIntent = z.output<
  typeof automationScheduleIntentSchema
>;
