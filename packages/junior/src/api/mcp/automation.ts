/** Own the MCP view of one Automation, shared by the automation tools. */
import * as z from "zod";
import type { AutomationListItem } from "@/automations/schema";
import { automationTaskSchema } from "@/automations/task";
import { destinationFilterValue } from "@/automations/creator";
import { getDashboardTaskLink } from "@/chat/dashboard-link";
import type { AppContext } from "@/app/context-types";

/** MCP view of one Automation. It omits cost and run-count charts. */
export const mcpAutomationSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["scheduled", "event"]),
    title: z.string(),
    task: automationTaskSchema,
    status: z.enum(["active", "blocked", "paused", "completed"]),
    statusReason: z.string().optional(),
    trigger: z
      .string()
      .describe("The schedule, or the events and filters that start a run."),
    nextRunAt: z.string().optional(),
    destination: z.string().describe("Slack channel that gets the results."),
    destinationId: z
      .string()
      .describe("The destination filter value of searchAutomations."),
    createdBy: z.string(),
    ownedByYou: z.boolean(),
    lastRunAt: z.string().optional(),
    lastRunStatus: z.enum(["blocked", "completed", "failed"]).optional(),
    lastThreadId: z.string().optional(),
    /** Deprecated: use `lastThreadId`. */
    lastConversationId: z.string().optional().meta({ deprecated: true }),
    url: z.string().optional(),
  })
  .strict();

function triggerText(automation: AutomationListItem): string {
  if (automation.kind === "scheduled") {
    return `${automation.schedule} (${automation.timezone})`;
  }
  const { events, exclude, filters } = automation.trigger;
  return [
    `${events.join(", ")} on ${automation.resource}`,
    ...filters,
    ...exclude.map((filter) => `skip when ${filter}`),
  ].join("; ");
}

/** Map an Automation list row or summary to its MCP view. */
export function mcpAutomation(
  app: Pick<AppContext, "config">,
  automation: AutomationListItem,
): z.output<typeof mcpAutomationSchema> {
  const url = getDashboardTaskLink(app, automation.id);
  return {
    id: automation.id,
    kind: automation.kind,
    title: automation.title,
    task: automation.task,
    status: automation.status,
    ...(automation.statusReason
      ? { statusReason: automation.statusReason }
      : undefined),
    trigger: triggerText(automation),
    ...(automation.kind === "scheduled" && automation.nextRunAt
      ? { nextRunAt: automation.nextRunAt }
      : undefined),
    destination: automation.destination.label,
    destinationId: destinationFilterValue({
      platform: "slack",
      ...automation.destination,
    }),
    createdBy: automation.createdBy,
    ownedByYou: automation.ownedByViewer,
    ...(automation.lastRunAt ? { lastRunAt: automation.lastRunAt } : undefined),
    ...(automation.lastRunStatus
      ? { lastRunStatus: automation.lastRunStatus }
      : undefined),
    ...(automation.lastThreadId
      ? {
          lastThreadId: automation.lastThreadId,
          lastConversationId: automation.lastThreadId,
        }
      : undefined),
    ...(url ? { url } : undefined),
  };
}
