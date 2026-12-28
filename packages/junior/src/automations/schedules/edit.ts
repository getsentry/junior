import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import { scheduledAutomationEditSchema } from "@/automations/edit-schema";
import { isDeepStrictEqual } from "node:util";
import {
  AutomationEditError,
  changesAutomationTask,
  editAutomationFields,
} from "@/automations/edit-rules";
import { compileScheduleIntent, ScheduleIntentError } from "./schedule-intent";
import { defaultTimezone } from "@/chat/identities/timezone";
import type { ScheduledAutomation } from "@/db/scheduled-automation";
import type * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";

export async function editScheduledAutomation(
  app: Pick<BaseContext, "config" | "paths"> &
    Pick<PluginsContext, "catalog"> &
    SkillsContext &
    SlackWorkspaceContext,
  current: ScheduledAutomation,
  input: z.output<typeof scheduledAutomationEditSchema>,
  isCreator: boolean,
  nowMs: number,
): Promise<ScheduledAutomation> {
  if (current.status === "completed" || current.status === "deleted") {
    throw new AutomationEditError(
      "Completed scheduled automations cannot be updated. Create a new automation instead.",
    );
  }
  let compiled;
  if (input.schedule !== undefined) {
    try {
      compiled = compileScheduleIntent({
        defaultTimezone: current.schedule.timezone || defaultTimezone(app),
        intent: input.schedule,
        nowMs,
      });
    } catch (error) {
      if (error instanceof ScheduleIntentError)
        throw new AutomationEditError(error.message, "schedule");
      throw error;
    }
  }
  const changesExecution =
    changesAutomationTask(current.task, input) ||
    (compiled !== undefined &&
      !isDeepStrictEqual(compiled.schedule, current.schedule));
  const fields = await editAutomationFields(
    app,
    current,
    input,
    isCreator,
    changesExecution,
  );
  return {
    ...current,
    ...fields,
    updatedAtMs: nowMs,
    schedule: compiled?.schedule ?? current.schedule,
    nextRunAtMs: compiled?.nextRunAtMs ?? current.nextRunAtMs,
    ...(compiled !== undefined ? { runNowAtMs: undefined } : undefined),
  };
}
