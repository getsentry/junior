import type {
  AutomationExecution,
  AutomationRun,
  AutomationListItem,
} from "@sentry/junior/api/schema";
import type { StatusChipTone } from "../../components/StatusChip";
import { formatTime } from "../../time";

type ScheduledAutomation = Extract<AutomationListItem, { kind: "scheduled" }>;

export function automationScheduleLabel(
  automation: ScheduledAutomation,
): string {
  return automation.schedule.includes(automation.timezone)
    ? automation.schedule
    : `${automation.schedule} (${automation.timezone})`;
}

export function formatAutomationRunTime(
  value: string,
  timeZone?: string,
): string {
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    timeZoneName: "short",
    year: "numeric",
  };
  return formatTime(value, timeZone ? { ...options, timeZone } : options);
}

export function automationRunStatusTone(
  status: AutomationExecution["status"],
): StatusChipTone {
  if (status === "failed") return "danger";
  if (status === "blocked") return "warning";
  if (status === "stopped") return "neutral";
  return "success";
}

export function automationRunTitle(
  run: AutomationExecution,
  automationTitle: string,
): string {
  return run.title?.trim() || (run.threadId ? automationTitle : "No thread");
}

export function automationRunOf(
  execution: AutomationExecution,
  automation: AutomationListItem,
): AutomationRun {
  return {
    ...execution,
    automationId: automation.id,
    automationTitle: automation.title,
    kind: automation.kind,
  };
}
