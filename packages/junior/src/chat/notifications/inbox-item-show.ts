import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { ShowInboxItem } from "@/inbox/changes";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { syncInboxItemSlackCards } from "@/chat/slack/inbox-item-card-sync";
import { getInboxItem } from "@/inbox/store";
import { endDismissedQuestionLiveActivities } from "@/live-activities/push";
import { syncInboxItemPush } from "./inbox-item-push";
import { reloadWidgets } from "./widget-push";

export function createInboxItemShow(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  getSlackAdapter?: () => SlackAdapter,
): ShowInboxItem {
  return async (itemId, item) => {
    await syncInboxItemSlackCards(app, { getSlackAdapter, item, itemId });
    const loaded = item ?? (await getInboxItem(app.sql.db(), itemId));
    await syncInboxItemPush(app, itemId, { item: loaded });
    if (loaded) await endDismissedQuestionLiveActivities(app, loaded);
    if (loaded?.kind === "action") {
      await reloadWidgets(
        app,
        loaded.assignees.map((assignee) => assignee.userId),
      );
    }
  };
}
