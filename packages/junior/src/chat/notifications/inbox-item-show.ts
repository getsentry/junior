import type { BaseContext } from "@/base-context";
import type { NotificationsContext } from "@/chat/notifications/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { ThreadsContext } from "@/threads/context";
import { getInboxItem, type InboxItem } from "@/inbox-items/store";
import { endDismissedQuestionLiveActivities } from "@/chat/notifications/live-activities/push";
import { syncInboxItemPush } from "./inbox-item-push";
import { reloadWidgets } from "./widget-push";

export async function showInboxItemOnDevices(
  app: NotificationsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    SlackWorkspaceContext &
    Pick<ThreadsContext, "stores">,
  itemId: string,
  item: InboxItem | undefined,
): Promise<void> {
  const loaded = item ?? (await getInboxItem(app.sql.db(), itemId));
  await syncInboxItemPush(app, itemId, { item: loaded });
  if (loaded) await endDismissedQuestionLiveActivities(app, loaded);
  if (loaded?.kind === "action") {
    await reloadWidgets(
      app,
      loaded.assignees.map((assignee) => assignee.userId),
    );
  }
}
