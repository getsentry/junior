import type {
  ThreadChangeBatch,
  PluginThreadChanges,
  PluginThreadInboxItems,
} from "@sentry/junior-plugin-api";

/**
 * Fake batch writes that apply each entry through the fake Inbox store of
 * a harness, in the order of core. Core saves a batch in one transaction; the
 * plugin tests check only which entries the plugin sends, and `batches`
 * records which of them it sends together. A test without Inbox item stores
 * checks no item closes.
 */
export function conversationChangesThrough(stores: {
  batches?: ThreadChangeBatch[];
  inboxItems?: PluginThreadInboxItems;
}): PluginThreadChanges {
  return {
    async apply(batch) {
      stores.batches?.push(batch);
      const { inboxItems } = stores;
      if (!inboxItems) return;
      for (const entry of batch.inboxItems ?? []) {
        await inboxItems.forThread(entry.threadId).close(entry.close);
      }
    },
  };
}
