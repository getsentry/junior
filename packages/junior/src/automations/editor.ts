import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { automationEventCatalog } from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  compileScheduleIntent,
  ScheduleIntentError,
  type ScheduleIntent,
} from "@/automations/schedules/schedule-intent";
import { AutomationEditError } from "./edit-rules";
import { readViewerAutomationEdit } from "./edit";
import type { User } from "@sentry/junior-plugin-api";

export function readAutomationEventCatalog(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
) {
  return Object.entries(automationEventCatalog(buildEventCatalog(app))).map(
    ([namespace, registration]) => ({
      namespace,
      displayName: registration.displayName ?? namespace,
      events: Object.fromEntries(
        Object.entries(registration.events).map(([eventType, declaration]) => [
          eventType,
          { reach: declaration.reach },
        ]),
      ),
      anyResourceFields: registration.anyResourceFields,
      resourceTypes: registration.resourceTypes,
    }),
  );
}

export async function previewAutomationSchedule(
  app: Pick<BaseContext, "sql">,
  user: User,
  id: string,
  intent: ScheduleIntent,
) {
  const automation = await readViewerAutomationEdit(app, user, id);
  if (automation.kind !== "scheduled")
    throw new AutomationEditError(
      "Only Scheduled automations have a Schedule.",
      "schedule",
    );
  if (automation.status === "completed")
    throw new AutomationEditError(
      "Completed automations cannot be edited.",
      "schedule",
    );
  try {
    return compileScheduleIntent({
      defaultTimezone: automation.schedule.timezone,
      intent,
      nowMs: Date.now(),
    });
  } catch (error) {
    if (error instanceof ScheduleIntentError)
      throw new AutomationEditError(error.message, "schedule");
    throw error;
  }
}
