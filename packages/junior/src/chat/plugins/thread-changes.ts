import type { AppContext } from "@/app/context-types";
import {
  MAX_CONVERSATION_CHANGES,
  type ThreadChangeBatch,
  type PluginThreadChanges,
} from "@sentry/junior-plugin-api";
import { mapBounded } from "@/fan-out";
import type { ShowInboxItem } from "@/inbox/changes";
import { closePluginInboxItems } from "@/inbox/plugin";

/**
 * Apply one plugin's batch of Inbox item changes in one transaction, so
 * readers and the version token see all of it or none of it. Each entry
 * has the checks of its `forThread` call. The Slack cards and pushes
 * run after the commit, so they show the closed items.
 */
export function createPluginThreadChanges(
  app: Pick<AppContext, "plugins" | "sql">,
  args: {
    plugin: string;
    show: ShowInboxItem;
  },
): PluginThreadChanges {
  return {
    async apply(batch: ThreadChangeBatch) {
      const inboxItems = batch.inboxItems ?? [];
      const count = inboxItems.length;
      if (count > MAX_CONVERSATION_CHANGES) {
        throw new Error(
          `A conversation change batch has ${count} entries, more than the limit of ${MAX_CONVERSATION_CHANGES}`,
        );
      }
      if (count === 0) return;
      const closedItemIds = await app.sql.db().transaction(
        async (tx) =>
          await closePluginInboxItems(
            tx,
            args.plugin,
            inboxItems.map((entry) => ({
              ...entry.close,
              conversationId: entry.threadId,
            })),
          ),
      );
      await mapBounded(closedItemIds, (itemId) => args.show(itemId));
    },
  };
}
