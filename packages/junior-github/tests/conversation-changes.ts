import type {
  ThreadChangeBatch,
  PluginThreadChanges,
  PluginThreadInboxItems,
} from "@sentry/junior-plugin-api";

export function threadChangesThrough(stores: {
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
