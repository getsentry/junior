import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import {
  eventTriggerText,
  type ObjectAnnotation,
  type User,
} from "@sentry/junior-plugin-api";
import type { AutomationSummary } from "@/automations/schema";
import {
  readViewerAutomationSummary,
  resolveViewerTaskCandidate,
} from "@/automations/read";
import { automationCardStatus } from "@/automations/card";
import { automationTaskDescription } from "@/db/automation-task";
import {
  getDashboardTaskLink,
  parseDashboardTaskLink,
} from "@/chat/dashboard-link";

function automationObjectCard(
  automation: AutomationSummary,
  url: string,
): ObjectAnnotation {
  const { status, warning } = automationCardStatus({
    status: automation.status,
    statusReason: automation.statusReason,
    triggerProblems:
      automation.kind === "event" ? automation.trigger.problems : undefined,
  });
  const title = automation.title.slice(0, 512);
  const note =
    warning ??
    (status === "completed" ? "This automation has completed." : undefined);
  return {
    kind: "object",
    objectType: "automation",
    key: automation.id,
    label: title.slice(0, 256),
    title,
    url,
    description: automationTaskDescription(automation.task).slice(0, 4000),
    status,
    trigger: (automation.kind === "scheduled"
      ? automation.schedule
      : eventTriggerText(automation.resource, automation.trigger)
    ).slice(0, 4000),
    ...(note ? { warning: note.slice(0, 1000) } : undefined),
  };
}

export async function canViewAutomationLink(
  app: Pick<BaseContext, "config" | "sql">,
  viewer: User,
  url: URL,
): Promise<boolean> {
  const id = parseDashboardTaskLink(app, url.href);
  return Boolean(id && (await resolveViewerTaskCandidate(app, viewer, id)));
}

export async function resolveAutomationLink(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  viewer: User,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const id = parseDashboardTaskLink(app, url.href);
  const link = id && getDashboardTaskLink(app, id);
  const automation =
    link && (await readViewerAutomationSummary(app, viewer, id));
  return automation ? automationObjectCard(automation, link) : undefined;
}
