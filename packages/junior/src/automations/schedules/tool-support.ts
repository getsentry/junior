import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import type { AnnotatedObject } from "@sentry/junior-plugin-api";
import { getDashboardTaskLink } from "@/chat/dashboard-link";
import * as z from "zod";
import type { AutomationDestination } from "@/automations/creator";
import {
  saveAutomationCardResult,
  automationResultFields,
  automationResultFieldSchemas,
} from "@/automations/result";
import type {
  ScheduledAutomation,
  ScheduledAutomationThreadAccess,
} from "@/db/scheduled-automation";
import { automationTaskSchema } from "@/db/automation-task";

export const compactTaskResultSchema = z
  .object({
    type: z.literal("scheduled"),
    id: z.string(),
    title: z.string().nullable(),
    status: z.enum(["active", "blocked", "paused", "completed", "deleted"]),
    status_reason: z.string().nullable(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    original_request: z.string().nullable(),
    task: automationTaskSchema,
    schedule: z.string(),
    timezone: z.string(),
    recurrence: z.unknown().nullable(),
    next_run_at: z.string().nullable(),
    ...automationResultFieldSchemas,
    conversation_access: z
      .object({
        audience: z.enum(["direct", "group", "channel"]),
        visibility: z.enum(["private", "public"]),
      })
      .strict(),
    url: z.string().url().nullable(),
    last_run_at: z.string().nullable(),
    run_now_at: z.string().nullable(),
  })
  .strict();

export function getThreadAccess(
  destination: AutomationDestination,
  visibility: "public" | "private" | undefined,
): ScheduledAutomationThreadAccess {
  if (destination.channelId.startsWith("D")) {
    return { audience: "direct", visibility: "private" };
  }
  if (destination.channelId.startsWith("G")) {
    return { audience: "group", visibility: "private" };
  }
  return {
    audience: "channel",
    visibility: visibility === "public" ? "public" : "private",
  };
}

export function compactTask(
  app: Pick<BaseContext, "config">,
  task: ScheduledAutomation,
  isCreator: boolean,
) {
  return compactTaskResultSchema.parse({
    type: "scheduled",
    id: task.id,
    title: task.title?.trim() || null,
    status: task.status,
    status_reason: task.statusReason ?? null,
    created_at: new Date(task.createdAtMs).toISOString(),
    updated_at: new Date(task.updatedAtMs).toISOString(),
    original_request: task.originalRequest ?? null,
    task: task.task,
    schedule: task.schedule.description,
    timezone: task.schedule.timezone,
    recurrence: task.schedule.recurrence
      ? {
          frequency: task.schedule.recurrence.frequency,
          interval: task.schedule.recurrence.interval,
          start_date: task.schedule.recurrence.startDate,
          time: task.schedule.recurrence.time,
          weekdays: task.schedule.recurrence.weekdays,
          month: task.schedule.recurrence.month,
          day_of_month: task.schedule.recurrence.dayOfMonth,
        }
      : null,
    next_run_at: task.nextRunAtMs
      ? new Date(task.nextRunAtMs).toISOString()
      : null,
    ...automationResultFields(task, isCreator),
    conversation_access: task.conversationAccess,
    url: getDashboardTaskLink(app, task.id) ?? null,
    last_run_at: task.lastRunAtMs
      ? new Date(task.lastRunAtMs).toISOString()
      : null,
    run_now_at: task.runNowAtMs
      ? new Date(task.runNowAtMs).toISOString()
      : null,
  });
}

export async function scheduleAutomationToolResult(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  task: ScheduledAutomation,
  isCreator: boolean,
  action: AnnotatedObject["action"],
) {
  return saveAutomationCardResult(
    app,
    threadId,
    compactTask(app, task, isCreator),
    { task: task.task, fallbackTitle: "Scheduled automation" },
    action,
  );
}
