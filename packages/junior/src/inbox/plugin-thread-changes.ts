import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  MAX_CONVERSATION_CHANGES,
  type ThreadChangeBatch,
  type PluginThreadChanges,
} from "@sentry/junior-plugin-api";
import { mapBounded } from "@/fan-out";
import type { ShowInboxItem } from "@/inbox-items/deliveries";
import { closePluginInboxItems } from "@/inbox/plugin";

export function createPluginThreadChanges(
  app: Pick<BaseContext, "sql"> & Pick<PluginsContext, "plugins">,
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
              threadId: entry.threadId,
            })),
          ),
      );
      await mapBounded(closedItemIds, (itemId) => args.show(itemId));
    },
  };
}
