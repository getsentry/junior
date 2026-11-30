import type { AppContext } from "@/app/context-types";
import { automationTaskDescription } from "@/chat/automations/task";
import { getDashboardTaskLink } from "@/chat/dashboard-link";
import { getEventAutomation } from "@/chat/event-automations/store";
import { runBestEffort } from "@/chat/logging";
import { readScheduledAutomation } from "@/chat/scheduled-automations/tasks";
import { fallbackShortTitle } from "@/chat/services/short-title";
import { escapeSlackMrkdwnText, formatSlackLink } from "@/chat/slack/mrkdwn";
import {
  openSlackDirectMessage,
  // ast-grep-ignore: no-raw-slack-turn-post -- DM to the Automation creator, not Turn output
  postSlackMessage,
} from "@/chat/slack/outbound";

/** Identify the Automation that a run blocked. */
export interface BlockedAutomationRef {
  automationId: string;
  kind: "event" | "scheduled";
}

function buildBlockedNoticeText(
  app: Pick<AppContext, "config">,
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

/**
 * Tell an Automation's creator in a direct message that a run blocked it,
 * and why. Call this once, after the Automation itself is stored as blocked,
 * so the dashboard matches the notice. The notice is best-effort: the reason
 * also shows on the dashboard and in the Automation tools.
 */
export async function notifyAutomationBlocked(
  app: Pick<AppContext, "config" | "sql">,
  ref: BlockedAutomationRef & {
    /** The blocked dispatch. A run that blocked before dispatch has none. */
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
      // ast-grep-ignore: no-raw-slack-turn-post -- DM to the Automation creator, not Turn output
      await postSlackMessage(app, {
        channelId: await openSlackDirectMessage(
          app,
          task.createdBy.slackUserId,
        ),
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
