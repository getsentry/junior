import type { BaseContext } from "@/base-context";
import { automationTaskDescription } from "@/db/automation-task";
import { getDashboardTaskLink } from "@/chat/dashboard-link";
import { getEventAutomation } from "@/automations/events/store";
import { runBestEffort } from "@/chat/logging";
import { readScheduledAutomation } from "@/automations/schedules/tasks";
import { fallbackShortTitle } from "@/threads/short-title";
import {
  escapeSlackMrkdwnText,
  formatSlackLink,
} from "@/chat/slack-format/mrkdwn";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";

export interface BlockedAutomationRef {
  automationId: string;
  kind: "event" | "scheduled";
}

function buildBlockedNoticeText(
  app: Pick<BaseContext, "config">,
  automationId: string,
  title: string,
  reason: string,
): string {
  const url = getDashboardTaskLink(app, automationId);
  return [
    `Your automation *${escapeSlackMrkdwnText(title)}* is blocked. It won't run again until you resume it.`,
    `> ${escapeSlackMrkdwnText(reason.replace(/\s+/g, " ").trim())}`,
    url
      ? `Fix the problem, then ${formatSlackLink(url, "resume it")}.`
      : "Fix the problem, then ask me to resume it.",
  ].join("\n");
}

export async function notifyAutomationBlocked(
  app: Pick<BaseContext, "config" | "sql"> & SlackWorkspaceContext,
  ref: BlockedAutomationRef & {
    dispatchId?: string;
    reason: string;
  },
): Promise<void> {
  await runBestEffort(
    async () => {
      const task =
        ref.kind === "scheduled"
          ? await readScheduledAutomation(app.sql.db(), ref.automationId)
          : await getEventAutomation(app.sql.db(), ref.automationId);
      if (!task) return;
      const title =
        task.title ??
        fallbackShortTitle(
          automationTaskDescription(task.task),
          ref.kind === "scheduled"
            ? "Scheduled automation"
            : "Event automation",
        );
      await app.slackWorkspace.sendDirectMessage({
        userId: task.createdBy.slackUserId,
        text: buildBlockedNoticeText(app, ref.automationId, title, ref.reason),
      });
    },
    "automation.blocked_notice.failed",
    {
      "app.task.type": ref.kind,
      ...(ref.dispatchId ? { "app.dispatch.id": ref.dispatchId } : undefined),
    },
  );
}
