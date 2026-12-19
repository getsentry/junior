import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { ShowInboxItem } from "@/inbox/changes";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { syncInboxItemSlackCards } from "@/chat/slack/inbox-item-card-sync";
import { syncInboxItemPush } from "./inbox-item-push";

export function createInboxItemShow(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  getSlackAdapter?: () => SlackAdapter,
): ShowInboxItem {
  return async (itemId, item) => {
    await syncInboxItemSlackCards(app, { getSlackAdapter, item, itemId });
    await syncInboxItemPush(app, itemId, { item });
  };
}
