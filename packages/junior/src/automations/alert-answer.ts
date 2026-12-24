import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { User } from "@sentry/junior-plugin-api";
import {
  AUTOMATION_ALERT_STEP_FIELD_ID,
  AUTOMATION_ALERT_STEPS,
} from "@/automations/alert-items";
import { AutomationEditError } from "@/automations/edit-rules";
import { ViewerTaskNotFoundError } from "@/automations/read";
import { InboxItemActionError } from "@/inbox-items/action-error";
import { takeViewerAutomationAlertStep } from "@/automations/edit";
import type { InboxItem } from "@/inbox-items/store";

function isStepLabel(
  label: string,
): label is keyof typeof AUTOMATION_ALERT_STEPS {
  return Object.hasOwn(AUTOMATION_ALERT_STEPS, label);
}

export async function answerAutomationAlert(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  args: {
    item: InboxItem;
    user: User;
  },
): Promise<void> {
  const label = args.item.answer?.values[AUTOMATION_ALERT_STEP_FIELD_ID]?.[0];
  if (!label || !isStepLabel(label)) return;
  try {
    await takeViewerAutomationAlertStep(
      app,
      args.user,
      args.item.owner.id,
      AUTOMATION_ALERT_STEPS[label],
    );
  } catch (error) {
    if (error instanceof ViewerTaskNotFoundError) {
      throw new InboxItemActionError("not_found", "Automation not found.");
    }
    if (error instanceof AutomationEditError) {
      throw new InboxItemActionError("invalid", error.message);
    }
    throw error;
  }
}
