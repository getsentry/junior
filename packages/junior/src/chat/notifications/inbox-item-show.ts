import type { AppContext } from "@/app/context-types";
import { getInboxItem, type InboxItem } from "@/inbox-items/store";
import { endDismissedQuestionLiveActivities } from "@/chat/notifications/live-activities/push";
import { syncInboxItemPush } from "./inbox-item-push";
import { reloadWidgets } from "./widget-push";

export async function showInboxItemOnDevices(
  app: Pick<
    AppContext,
    | "apns"
    | "config"
    | "plugins"
    | "slackWorkspace"
    | "sql"
    | "state"
    | "stores"
  >,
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
