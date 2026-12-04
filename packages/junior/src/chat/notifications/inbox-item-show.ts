import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { ShowInboxItem } from "@/chat/inbox-items/changes";
import { syncInboxItemSlackCards } from "@/chat/slack/inbox-item-card-sync";
import { syncInboxItemPush } from "./inbox-item-push";

/**
 * Return the `ShowInboxItem` for app setup: the item's Slack cards, then
 * its push. The push reads the cards, so an item that Slack shows pushes
 * only after its card waited. Pass `getSlackAdapter` outside Slack work so each card uses the
 * token of its workspace.
 */
export function createInboxItemShow(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  getSlackAdapter?: () => SlackAdapter,
): ShowInboxItem {
  return async (itemId, item) => {
    await syncInboxItemSlackCards(app, { getSlackAdapter, item, itemId });
    await syncInboxItemPush(app, itemId, { item });
  };
}
