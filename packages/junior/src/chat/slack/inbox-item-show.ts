import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import { showInboxItemOnDevices } from "@/chat/notifications/inbox-item-show";
import { syncInboxItemSlackCards } from "@/chat/slack/inbox-item-card-sync";
import type { ShowInboxItem } from "@/inbox-items/deliveries";

export function createInboxItemShow(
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
  getSlackAdapter?: () => SlackAdapter,
): ShowInboxItem {
  return async (itemId, item) => {
    await syncInboxItemSlackCards(app, { getSlackAdapter, item, itemId });
    await showInboxItemOnDevices(app, itemId, item);
  };
}
